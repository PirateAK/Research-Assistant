import { afterAll, beforeAll, expect, test } from 'bun:test'
import { Miniflare } from 'miniflare'
import { createApp } from '../src/worker/app'
import { buildQuery } from '../src/worker/research'
import {
  documentsFromHtml,
  imagesFromHtml,
  textFromHtml,
} from '../src/worker/page'
import { pageSeeds, safeAddress } from '../src/worker/readpage'
import {
  oldMapQueries,
  parseArchive,
  parseBooks,
  parseCommons,
  parseNominatim,
  parseOpenverse,
  parseWiki,
} from '../src/worker/media'
import { emptySearchFields, type Block } from '../src/shared/types'
import {
  builtinTemplates,
  suggestTemplates,
  totalTarget,
  type EvidenceKind,
  type FieldType,
  type Template,
} from '../src/shared/templates'
import {
  citedBlocks,
  documentMarkdown,
  documentWords,
  emptyDocument,
  fieldDiffs,
  fieldIsEmpty,
  fieldNote,
  fieldText,
  quoteFor,
  readDocument,
  usedCitationNumbers,
  handInChecks,
  partLayout,
  printedCaption,
} from '../src/shared/document'
import {
  currentUser,
  guestCookie,
  guestId,
  guestUser,
  isGuestUser,
  isOwner,
  newGuestId,
  signInProblemPage,
  type Env,
} from '../src/worker/auth'
import {
  ProviderError,
  realProviders,
  type Providers,
  type WebResult,
} from '../src/worker/providers'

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
      delete: async (keys: string | string[]) => {
        for (const key of Array.isArray(keys) ? keys : [keys]) files.delete(key)
      },
    } as unknown as R2Bucket,
  }
}, 20_000)
afterAll(() => runtime.dispose())

let webResults: WebResult[] = []
let tavilyResults: WebResult[] = []
let tavilyFailure: Error | null = null
const askedSearch: { current: Record<string, unknown> | null } = { current: null }
const askedTavily: { current: { query: string; options: Record<string, unknown> } | null } = {
  current: null,
}
// A helper stops TypeScript from forgetting what the fake provider recorded.
const asked = (): Record<string, unknown> => askedSearch.current ?? {}
const tavilyAsked = () => askedTavily.current
const sent: { to: string; subject: string }[] = []
const providers: Providers = {
  async search(_query, options) {
    askedSearch.current = options as unknown as Record<string, unknown>
    // A real service returns no more than the asked number.
    return webResults.slice(0, options.count)
  },
  async tavilySearch(query, options) {
    askedTavily.current = {
      query,
      options: options as unknown as Record<string, unknown>,
    }
    if (tavilyFailure) throw tavilyFailure
    return tavilyResults.slice(0, Math.min(20, options.count))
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
    fields: { sites: string; match: string }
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
    keys: { search: boolean; tavily: boolean; image: boolean; email: boolean }
  }
  expect(plain.keys.search).toBe(false)
  expect(plain.keys.tavily).toBe(false)
  expect(plain.keys.image).toBe(false)

  const keyed = await app.request(
    'https://app.example.test/api/session',
    {
      headers: {
        'test-user': 'alice',
        'x-search-key': 'exa-from-settings',
        'x-tavily-key': 'tavily-from-settings',
        'x-vision-key': 'vision-from-settings',
      },
    },
    env,
  )
  const body = (await keyed.json()) as {
    keys: { search: boolean; tavily: boolean; image: boolean; email: boolean }
  }
  expect(body.keys.search).toBe(true)
  expect(body.keys.tavily).toBe(true)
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

test('refine adds only new Tavily blocks and keeps the same filters', async () => {
  webResults = [
    {
      title: 'Harbour report',
      url: 'https://council.example/report',
      snippet: 'Clean water data.',
      publishedAt: null,
    },
  ]
  const created = (await (
    await call('/api/searches', 'refiner', 'POST', {
      fields: { ...fields, text: 'harbour', include: 'water', exclude: 'boat' },
    })
  ).json()) as SearchBody
  const searchId = created.search.id
  await call('/api/filters', 'refiner', 'POST', {
    kind: 'site',
    value: 'blocked.example',
  })
  tavilyFailure = null
  tavilyResults = [
    {
      title: 'Harbour report duplicate',
      url: 'https://www.council.example/report/',
      snippet: 'Clean water data.',
      publishedAt: Date.UTC(2024, 4, 1),
    },
    {
      title: 'New harbour water report',
      url: 'https://fresh.example/water',
      snippet: 'Clean water data from a new source.',
      publishedAt: Date.UTC(2024, 4, 2),
    },
    {
      title: 'Older harbour water report',
      url: 'https://older.example/water',
      snippet: 'Clean water data from an old source.',
      publishedAt: Date.UTC(2025, 0, 1),
    },
    {
      title: 'Undated water page',
      url: 'https://undated.example/water',
      snippet: 'Clean water data with no date.',
      publishedAt: null,
    },
    {
      title: 'Harbour boat advert',
      url: 'https://boat.example/x',
      snippet: 'Water and a boat.',
      publishedAt: null,
    },
    {
      title: 'Blocked water page',
      url: 'https://blocked.example/page',
      snippet: 'Clean water data.',
      publishedAt: null,
    },
    {
      title: 'Other page',
      url: 'https://other.example/page',
      snippet: 'No useful word.',
      publishedAt: null,
    },
  ]
  const refined = await app.request(
    `https://app.example.test/api/searches/${searchId}/refine`,
    {
      method: 'POST',
      headers: {
        'test-user': 'refiner',
        Origin: env.APP_ORIGIN!,
        'Content-Type': 'application/json',
        'x-tavily-key': 'tvly-from-settings',
      },
    },
    env,
  )
  expect(refined.status).toBe(200)
  const body = (await refined.json()) as SearchBody & { added: number }
  expect(body.added).toBe(1)
  expect(body.search.blocks.map((block) => block.url).sort()).toEqual([
    'https://council.example/report',
    'https://fresh.example/water',
  ])
  expect(body.message).toContain('1 new block')
  expect(tavilyAsked()?.options).toMatchObject({
    from: fields.from,
    to: fields.to,
    type: 'neural',
  })
  expect((await call(`/api/searches/${searchId}`, 'other')).status).toBe(404)
})

test('refine keeps only trusted sites for a trusted-site search', async () => {
  webResults = []
  tavilyFailure = null
  const created = (await (
    await call('/api/searches', 'trusted-refiner', 'POST', {
      fields: { ...fields, sites: 'trusted' },
    })
  ).json()) as SearchBody
  tavilyResults = [
    {
      title: 'Water agency report',
      url: 'https://www.agency.gov/water',
      snippet: 'Clean water data.',
      publishedAt: Date.UTC(2024, 3, 1),
    },
    {
      title: 'Water blog',
      url: 'https://blog.example/water',
      snippet: 'Clean water data.',
      publishedAt: Date.UTC(2024, 3, 1),
    },
  ]
  const refined = await app.request(
    `https://app.example.test/api/searches/${created.search.id}/refine`,
    {
      method: 'POST',
      headers: {
        'test-user': 'trusted-refiner',
        Origin: env.APP_ORIGIN!,
        'Content-Type': 'application/json',
        'x-tavily-key': 'tvly-from-settings',
      },
    },
    env,
  )
  expect(refined.status).toBe(200)
  const body = (await refined.json()) as SearchBody & { added: number }
  expect(body.added).toBe(1)
  expect(body.search.blocks.map((block) => block.url)).toEqual([
    'https://www.agency.gov/water',
  ])
})

test('refine says when the Tavily key is missing or credits are used up', async () => {
  webResults = []
  tavilyResults = []
  const created = (await (
    await call('/api/searches', 'refusals', 'POST', { fields })
  ).json()) as SearchBody
  const missing = await call(
    `/api/searches/${created.search.id}/refine`,
    'refusals',
    'POST',
  )
  expect(missing.status).toBe(400)
  const missingBody = (await missing.json()) as { error: string }
  expect(missingBody.error).toContain('Tavily key')
  expect(missingBody.error).toContain('Settings')

  tavilyFailure = new ProviderError(
    'The Tavily free credits are used up. Wait for the monthly reset or add another key in Settings.',
  )
  const out = await app.request(
    `https://app.example.test/api/searches/${created.search.id}/refine`,
    {
      method: 'POST',
      headers: {
        'test-user': 'refusals',
        Origin: env.APP_ORIGIN!,
        'Content-Type': 'application/json',
        'x-tavily-key': 'tvly-test',
      },
    },
    env,
  )
  expect(out.status).toBe(502)
  expect(((await out.json()) as { error: string }).error).toContain('credits are used up')
  tavilyFailure = null
})

test('Tavily maps the search filters and reports used-up credits', async () => {
  const noKey = realProviders(env)
  await expect(
    noKey.tavilySearch('water', { count: 10, from: '', to: '' }),
  ).rejects.toThrow('Tavily key')

  const keyed = realProviders({ ...env, TAVILY_API_KEY: 'tvly-test' })
  const original = globalThis.fetch
  const calls: { url: string; body: Record<string, unknown>; auth: string }[] = []
  globalThis.fetch = (async (input, init) => {
    const headers = init?.headers as Record<string, string> | undefined
    calls.push({
      url: String(input),
      body: JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>,
      auth: headers?.authorization ?? '',
    })
    return new Response(
      JSON.stringify({
        results: [
          {
            title: 'Water page',
            url: 'https://water.example/page',
            content: 'Clean water.',
            published_date: '2024-05-02T00:00:00Z',
          },
        ],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  }) as typeof fetch
  try {
    const results = await keyed.tavilySearch('water', {
      count: 25,
      from: '2024-01-01',
      to: '2024-12-31',
      category: 'news',
      includeDomains: ['council.example', '*.gov'],
      excludeDomains: ['wikipedia.org', '*.wikipedia.org'],
      type: 'keyword',
    })
    expect(calls[0]!.url).toBe('https://api.tavily.com/search')
    expect(calls[0]!.auth).toBe('Bearer tvly-test')
    expect(calls[0]!.body).toMatchObject({
      query: 'water',
      search_depth: 'basic',
      max_results: 20,
      topic: 'news',
      start_date: '2024-01-01',
      end_date: '2024-12-31',
      filter_by_published_date: true,
      include_domains: ['council.example'],
      exclude_domains: ['wikipedia.org'],
    })
    expect(results).toEqual([
      {
        title: 'Water page',
        url: 'https://water.example/page',
        snippet: 'Clean water.',
        publishedAt: Date.UTC(2024, 4, 2),
      },
    ])

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ detail: { error: 'plan limit' } }), {
        status: 432,
      })) as unknown as typeof fetch
    await expect(
      keyed.tavilySearch('water', { count: 10, from: '', to: '' }),
    ).rejects.toThrow('credits are used up')
  } finally {
    globalThis.fetch = original
  }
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

test('the eight templates hold their fields and read an assignment brief', () => {
  expect(builtinTemplates.map((entry) => entry.id)).toEqual([
    'research',
    'lab',
    'fieldwork',
    'book',
    'case',
    'informational',
    'analytical',
    'blank',
  ])
  const lab = builtinTemplates.find((entry) => entry.id === 'lab')!
  expect(lab.fields.find((field) => field.id === 'results')?.type).toBe('table')
  expect(lab.fields.find((field) => field.id === 'results')?.columns).toEqual([
    'Trial',
    'Light',
    'Height cm',
  ])
  expect(totalTarget(lab)).toBe(680)
  // Placeholders are short instructions, never a model sentence to copy.
  for (const template of builtinTemplates)
    for (const field of template.fields)
      expect((field.placeholder ?? '').length).toBeLessThanOrEqual(80)

  expect(suggestTemplates('Write a lab report on the hypothesis and results')[0]?.id).toBe('lab')
  expect(suggestTemplates('Read the novel and discuss its themes')[0]?.id).toBe('book')
  expect(suggestTemplates('Evaluate the options and recommend one')[0]?.id).toBe('analytical')
  expect(suggestTemplates('')).toEqual([])
})

test('a moved and resized page box keeps its place for screen and print', () => {
  const lab = builtinTemplates.find((entry) => entry.id === 'lab')!
  const parts = lab.parts.map((part) =>
    part.type === 'title'
      ? { ...part, xMm: 30, yMm: 40, wMm: 180, hMm: 20 }
      : part.type === 'nameBlock'
        ? { ...part, yMm: 70, hMm: 15 }
        : part,
  )
  const places = partLayout(parts, lab.marginMm)
  const title = places.find((entry) => entry.part.type === 'title')!
  const name = places.find((entry) => entry.part.type === 'nameBlock')!
  expect(title.leftMm).toBe(10)
  expect(title.gapMm).toBe(20)
  // 180 mm would run past the text column, so it stops at 160 mm.
  expect(title.widthMm).toBe(160)
  expect(name.gapMm).toBe(10)
  // A box cannot reach past the text column in print.
  const wide = partLayout(
    [{ ...title.part, xMm: 60, wMm: 200 }],
    lab.marginMm,
  )[0]!
  expect(wide.leftMm + wide.widthMm).toBeLessThanOrEqual(170)
  // A caption prints only the writer's words.
  expect(printedCaption('  My photo  ')).toBe('My photo')
  expect(printedCaption('')).toBe('')
  expect(printedCaption(undefined)).toBe('')

  // Only a cited source prints, in the order the student first used it.
  const doc = {
    templateId: 'lab',
    title: 'T',
    header: { name: '', date: '', course: '' },
    values: { aim: 'First [2], then [1].', method: 'Nothing here.' },
    tables: {},
    images: {},
    citations: ['block-a', 'block-b'],
    checklist: {},
  }
  const report = {
    blocks: [
      { id: 'block-a', heading: 'A' },
      { id: 'block-b', heading: 'B' },
    ],
  } as never
  expect(citedBlocks(report, doc).map((entry) => `${entry.number}:${entry.block.heading}`)).toEqual([
    '1:A',
    '2:B',
  ])
  const unused = { ...doc, values: { aim: 'First [2].' } }
  expect(citedBlocks(report, unused).map((entry) => entry.number)).toEqual([2])
})

test('every plan template has its fields, types, targets and evidence', () => {
  type Spec = [string, string, FieldType, number, boolean, EvidenceKind]
  const plans: Record<string, Spec[]> = {
    research: [
      ['question', 'Question', 'long', 30, true, 'none'],
      ['background', 'Background', 'long', 200, true, 'number'],
      ['method', 'Method', 'long', 150, true, 'number'],
      ['findings', 'Findings', 'long', 350, true, 'number'],
      ['discussion', 'Discussion', 'long', 250, true, 'quote'],
      ['conclusion', 'Conclusion', 'long', 120, true, 'none'],
    ],
    lab: [
      ['aim', 'Aim', 'long', 40, true, 'none'],
      ['hypothesis', 'Hypothesis', 'long', 60, true, 'none'],
      ['equipment', 'Equipment', 'table', 0, true, 'none'],
      ['method', 'Method', 'long', 200, true, 'number'],
      ['results', 'Results', 'table', 0, true, 'number'],
      ['analysis', 'Analysis', 'long', 200, true, 'number'],
      ['errors', 'Errors', 'long', 80, true, 'none'],
      ['conclusion', 'Conclusion', 'long', 100, true, 'none'],
    ],
    fieldwork: [
      ['place', 'Place and time', 'text', 30, true, 'none'],
      ['date', 'Date of visit', 'date', 0, false, 'none'],
      ['weather', 'Weather', 'text', 20, false, 'none'],
      ['method', 'Method', 'long', 120, true, 'number'],
      ['observations', 'Observations', 'long', 300, true, 'number'],
      ['data', 'Data', 'table', 0, true, 'number'],
      ['interpretation', 'Interpretation', 'long', 200, true, 'quote'],
      ['limits', 'Limits', 'long', 80, true, 'none'],
      ['conclusion', 'Conclusion', 'long', 100, true, 'none'],
    ],
    book: [
      ['author', 'Author', 'text', 0, true, 'none'],
      ['booktitle', 'Title', 'text', 0, true, 'none'],
      ['year', 'Year', 'number', 0, false, 'none'],
      ['pages', 'Pages', 'number', 0, false, 'none'],
      ['kind', 'Kind of book', 'text', 0, false, 'none'],
      ['summary', 'Summary', 'long', 250, true, 'none'],
      ['themes', 'Themes', 'long', 250, true, 'quote'],
      ['style', 'Style', 'long', 150, true, 'quote'],
      ['view', 'My view', 'long', 150, true, 'none'],
    ],
    case: [
      ['context', 'Case and context', 'long', 150, true, 'none'],
      ['facts', 'Facts', 'long', 200, true, 'number'],
      ['evidence', 'Evidence', 'long', 250, true, 'quote'],
      ['analysis', 'Analysis', 'long', 200, true, 'number'],
      ['options', 'Options', 'long', 150, true, 'none'],
      ['recommendation', 'Recommendation', 'long', 120, true, 'none'],
    ],
    informational: [
      ['intro', 'Introduction', 'long', 100, true, 'none'],
      ['facts1', 'Facts 1', 'long', 150, true, 'number'],
      ['facts2', 'Facts 2', 'long', 150, true, 'number'],
      ['facts3', 'Facts 3', 'long', 150, true, 'number'],
      ['summary', 'Summary', 'long', 100, true, 'none'],
    ],
    analytical: [
      ['question', 'Question', 'long', 30, true, 'none'],
      ['fore', 'Evidence for', 'long', 200, true, 'number'],
      ['against', 'Evidence against', 'long', 200, true, 'number'],
      ['interpretation', 'Interpretation', 'long', 200, true, 'quote'],
      ['recommendation', 'Recommendation', 'long', 150, true, 'none'],
    ],
  }
  for (const [id, spec] of Object.entries(plans)) {
    const template = builtinTemplates.find((entry) => entry.id === id)
    expect(template).toBeDefined()
    expect(template!.fields).toHaveLength(spec.length)
    template!.fields.forEach((field, index) => {
      const [fieldId, label, type, words, required, evidence] = spec[index]!
      expect(field.id).toBe(fieldId)
      expect(field.label).toBe(label)
      expect(field.type).toBe(type)
      expect(field.words ?? 0).toBe(words)
      expect(field.required !== false).toBe(required)
      expect(field.evidence ?? 'none').toBe(evidence)
      expect(field.hint.length).toBeGreaterThan(4)
    })
    // Every field starts empty, and a word target makes the counter.
    const doc = emptyDocument(template!, 'Draft')
    for (const field of template!.fields) {
      if (field.type === 'image') continue
      if (field.type === 'table') {
        expect(doc.tables[field.id]!.flat().join('')).toBe('')
        expect(doc.tableColumns?.[field.id]).toEqual(field.columns)
      } else {
        expect(doc.values[field.id] ?? '').toBe('')
      }
    }
  }
  expect(totalTarget(builtinTemplates.find((entry) => entry.id === 'research')!)).toBe(1100)
  expect(totalTarget(builtinTemplates.find((entry) => entry.id === 'informational')!)).toBe(650)
  expect(totalTarget(builtinTemplates.find((entry) => entry.id === 'analytical')!)).toBe(780)
  expect(builtinTemplates.find((entry) => entry.id === 'blank')!.fields).toHaveLength(1)
})

test('a table keeps the columns the student adds', () => {
  const template = builtinTemplates.find((entry) => entry.id === 'fieldwork')!
  const doc = emptyDocument(template, 'Trip')
  doc.tableColumns = { ...doc.tableColumns, data: ['What', 'Count', 'Note', 'Colour'] }
  doc.tables.data = [['Kelp', '4', 'wet', 'green']]
  const read = readDocument(JSON.parse(JSON.stringify(doc)), template)!
  expect(read.tableColumns?.data).toEqual(['What', 'Count', 'Note', 'Colour'])
  expect(read.tables.data![0]).toEqual(['Kelp', '4', 'wet', 'green'])
  expect(documentMarkdown(read, template, [])).toContain(
    '| What | Count | Note | Colour |',
  )
  // A template column is used when the saved copy says nothing.
  const plain = readDocument({ title: 'Trip', tables: { data: [['Kelp']] } }, template)!
  expect(plain.tableColumns?.data).toEqual(['What', 'Count', 'Note'])
})

test('a browser without an account gets its own workspace, not a sign-in wall', async () => {
  const id = newGuestId()
  const cookie = guestCookie(id, true)
  expect(cookie).toContain('HttpOnly')
  expect(cookie).toContain('Secure')
  const request = new Request('https://app.example.test/', {
    headers: { cookie: `seen=1; ra_workspace=${id}; other=2` },
  })
  expect(guestId(request)).toBe(id)
  expect(guestId(new Request('https://app.example.test/', { headers: { cookie: 'ra_workspace=short' } }))).toBeNull()
  expect(isGuestUser(guestUser(request))).toBe(true)
  expect(guestUser(request)?.sub).toBe(`guest-${id}`)
  expect(guestUser(new Request('https://app.example.test/'))).toBeNull()
  expect(isGuestUser({ sub: 'user-123' })).toBe(false)

  // A browser that blocks cookies sends the same id in a header.
  const header = new Request('https://app.example.test/', {
    headers: { 'x-workspace': id },
  })
  expect(guestId(header)).toBe(id)
  expect(guestUser(header)?.sub).toBe(`guest-${id}`)
  const bad = new Request('https://app.example.test/', {
    headers: { 'x-workspace': 'not-an-id' },
  })
  expect(guestId(bad)).toBeNull()
})

test('the cookie follows the workspace header, so pages and API agree', async () => {
  const worker = (await import('../src/worker/index')).default
  const mine = newGuestId()
  const other = newGuestId()
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext
  const response = await worker.fetch(
    new Request('https://app.example.test/api/session', {
      headers: { cookie: `ra_workspace=${other}`, 'x-workspace': mine },
    }),
    env,
    ctx,
  )
  expect(response.headers.get('set-cookie') ?? '').toContain(`ra_workspace=${mine}`)
  const body = (await response.json()) as { user: { sub: string } }
  expect(body.user.sub).toBe(`guest-${mine}`)

  // A page load has no header: the cookie now names the same workspace.
  const page = await worker.fetch(
    new Request('https://app.example.test/api/session', {
      headers: { cookie: `ra_workspace=${mine}` },
    }),
    env,
    ctx,
  )
  const pageBody = (await page.json()) as { user: { sub: string } }
  expect(pageBody.user.sub).toBe(`guest-${mine}`)
})

test('a browser that blocks cookies keeps its workspace by header', async () => {
  const guestApp = createApp(async (request) => guestUser(request), () => providers)
  const asHeader = (id: string, path: string, method = 'GET', body?: unknown) =>
    guestApp.request(
      `https://app.example.test${path}`,
      {
        method,
        headers: {
          'x-workspace': id,
          Origin: env.APP_ORIGIN!,
          'Content-Type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      env,
    )
  const mine = newGuestId()
  const other = newGuestId()
  const session = (await (await asHeader(mine, '/api/session')).json()) as {
    mode: string
    user: { sub: string } | null
  }
  expect(session.mode).toBe('guest')
  expect(session.user?.sub).toBe(`guest-${mine}`)

  const made = await asHeader(mine, '/api/reports', 'POST', {
    name: 'No cookies',
    templateId: builtinTemplates[0]!.id,
  })
  expect(made.status).toBe(201)
  const created = (await made.json()) as { report: { id: string } }
  expect((await asHeader(mine, `/api/reports/${created.report.id}`)).status).toBe(200)
  expect((await asHeader(other, `/api/reports/${created.report.id}`)).status).toBe(404)
})

test('a written report can start with no sources, and each browser stays private', async () => {
  const guestApp = createApp(async (request) => guestUser(request), () => providers)
  const asGuest = (id: string, path: string, method = 'GET', body?: unknown) =>
    guestApp.request(
      `https://app.example.test${path}`,
      {
        method,
        headers: {
          cookie: `ra_workspace=${id}`,
          Origin: env.APP_ORIGIN!,
          'Content-Type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      env,
    )
  const mine = newGuestId()
  const other = newGuestId()
  const session = (await (await asGuest(mine, '/api/session')).json()) as {
    mode: string
    user: { sub: string } | null
  }
  expect(session.mode).toBe('guest')
  expect(session.user?.sub).toBe(`guest-${mine}`)

  const made = await asGuest(mine, '/api/reports', 'POST', {
    name: 'Radish light trial',
    templateId: builtinTemplates[0]!.id,
  })
  expect(made.status).toBe(201)
  const created = (await made.json()) as { report: { id: string; searchId: string; blocks: unknown[] } }
  expect(created.report.searchId).toBe('')
  expect(created.report.blocks).toHaveLength(0)

  const read = await asGuest(mine, `/api/reports/${created.report.id}`)
  expect(read.status).toBe(200)
  expect((await asGuest(other, `/api/reports/${created.report.id}`)).status).toBe(404)

  const unnamed = await asGuest(mine, '/api/reports', 'POST', { name: 'No template' })
  expect(unnamed.status).toBe(404)
})

test('a failed sign-in offers a retry and keeps the cookie that ends it', async () => {
  const headers = new Headers({ 'Set-Cookie': '__Host-freebuff_txn-x=; Max-Age=0' })
  const page = signInProblemPage('This sign-in expired. <Please> sign in & again.', headers)
  const text = await page.text()
  expect(page.status).toBe(400)
  expect(page.headers.get('Set-Cookie')).toContain('freebuff_txn')
  expect(page.headers.get('Content-Type')).toContain('text/html')
  expect(text).toContain('This sign-in expired. &lt;Please&gt; sign in &amp; again.')
  expect(text).toContain('href="/auth/freebuff/signin?returnTo=%2F"')
  expect(text).toContain('href="/"')
})

test('a save from an old copy stops instead of overwriting newer words', async () => {
  const search = (await (
    await call('/api/searches', 'clash', 'POST', { fields })
  ).json()) as SearchBody
  const made = (await (
    await call('/api/reports', 'clash', 'POST', {
      searchId: search.search.id,
      name: 'Two tabs',
      templateId: 'lab',
    })
  ).json()) as { report: { id: string; updatedAt?: number; document: { values: Record<string, string> } } }
  const id = made.report.id
  const first = (await (
    await call(`/api/reports/${id}`, 'clash')
  ).json()) as { report: { updatedAt: number; document: { values: Record<string, string> } } }
  const base = first.report.updatedAt

  const one = await call(`/api/reports/${id}`, 'clash', 'PATCH', {
    document: { ...first.report.document, values: { aim: 'Words from tab one.' } },
    baseUpdatedAt: base,
  })
  expect(one.status).toBe(200)
  const savedAt = ((await one.json()) as { updatedAt: number }).updatedAt
  expect(savedAt).toBeGreaterThan(base)

  // Tab two still holds the old copy, so its save must not land.
  const two = await call(`/api/reports/${id}`, 'clash', 'PATCH', {
    document: { ...first.report.document, values: { aim: 'Words from tab two.' } },
    baseUpdatedAt: base,
  })
  expect(two.status).toBe(409)
  const clash = (await two.json()) as {
    error: string
    report: { updatedAt: number; document: { values: Record<string, string> } }
  }
  expect(clash.error).toContain('changed somewhere else')
  expect(clash.report.updatedAt).toBe(savedAt)
  expect(clash.report.document.values.aim).toBe('Words from tab one.')

  // A writer who keeps the newer copy can save on top of it.
  const three = await call(`/api/reports/${id}`, 'clash', 'PATCH', {
    document: { ...first.report.document, values: { aim: 'Words from tab two.' } },
    baseUpdatedAt: clash.report.updatedAt,
  })
  expect(three.status).toBe(200)
  const now = (await (await call(`/api/reports/${id}`, 'clash')).json()) as {
    report: { document: { values: Record<string, string> } }
  }
  expect(now.report.document.values.aim).toBe('Words from tab two.')

  // An older client that sends no copy mark still saves.
  expect(
    (
      await call(`/api/reports/${id}`, 'clash', 'PATCH', {
        document: { ...first.report.document, values: { aim: 'No mark.' } },
      })
    ).status,
  ).toBe(200)
  await call(`/api/reports/${id}`, 'clash', 'DELETE')
  await call(`/api/searches/${search.search.id}`, 'clash', 'DELETE')
})

test('the conflict preview marks which fields differ between the two copies', () => {
  const template = {
    id: 'diff',
    name: 'Diff',
    purpose: '',
    style: 'plain',
    marginMm: 20,
    parts: [],
    fields: [
      { id: 'a', label: 'A', type: 'long', hint: '' },
      { id: 'b', label: 'B', type: 'long', hint: '' },
      { id: 'rows', label: 'Rows', type: 'table', columns: ['One', 'Two'] },
      { id: 'photo', label: 'Photo', type: 'image' },
    ],
  } as unknown as Template
  const base = {
    templateId: 'diff',
    title: 'Same name',
    header: { name: '', date: '', course: '' },
    values: { a: 'My words', b: '' },
    tables: { rows: [['Blue', '12']] },
    images: { photo: [{ imageId: 'i1', blockId: 'x', caption: 'Leaf' }] },
    citations: [],
    checklist: {},
  }
  const other = {
    ...base,
    values: { a: 'Other words', b: 'Only there' },
    tables: { rows: [['Blue', '12']] },
    images: { photo: [{ imageId: 'i1', blockId: 'x', caption: 'Leaf' }] },
  }
  const diffs = fieldDiffs(base, other, template)
  expect(diffs.map((entry) => `${entry.fieldId}:${entry.status}`)).toEqual([
    'a:differs',
    'b:other-only',
    'rows:same',
    'photo:same',
  ])
  expect(diffs[0]!.other).toBe('Other words')
  expect(diffs[1]!.mine).toBe('')

  // A field with words on this page and nothing on the other copy is marked too.
  const onlyMine = fieldDiffs({ ...base, values: { a: 'My words', b: 'Mine only' } }, other, template)
  expect(onlyMine.find((entry) => entry.fieldId === 'b')?.status).toBe('differs')
  const mineOnly = fieldDiffs(
    { ...base, values: { a: 'My words', b: 'Mine only' } },
    { ...other, values: { a: 'Other words', b: '' } },
    template,
  )
  expect(mineOnly.map((entry) => `${entry.fieldId}:${entry.status}`)).toEqual([
    'a:differs',
    'b:mine-only',
    'rows:same',
    'photo:same',
  ])
  // A changed caption counts as a change, and the table is read as rows.
  const caption = fieldDiffs(
    base,
    { ...other, images: { photo: [{ imageId: 'i1', blockId: 'x', caption: 'Stem' }] } },
    template,
  )
  expect(caption.find((entry) => entry.fieldId === 'photo')?.status).toBe('differs')
  expect(diffs.find((entry) => entry.fieldId === 'rows')?.other).toBe('Blue · 12')
})

test('the hand-in check lists what to fix and never changes the text', () => {
  const template = {
    id: 'mini',
    name: 'Mini',
    purpose: '',
    style: 'plain',
    marginMm: 20,
    parts: [],
    fields: [
      { id: 'aim', label: 'Aim', type: 'long', required: true, words: 100 },
      { id: 'method', label: 'Method', type: 'long', words: 200 },
      { id: 'results', label: 'Results', type: 'table', columns: ['Trial', 'Height'] },
      { id: 'photos', label: 'Photos', type: 'image' },
    ],
  } as unknown as Template
  const doc = {
    templateId: 'mini',
    title: 'T',
    header: { name: '', date: '', course: '' },
    values: { aim: '', method: 'One [1]. Two [2]. Three.' },
    tables: {},
    images: { photos: [{ imageId: 'i1', blockId: 'block-a', caption: ' ' }] },
    citations: ['block-a'],
    checklist: {},
  }
  const report = { blocks: [{ id: 'block-a', heading: 'A' }] } as never
  const checks = handInChecks(report, doc, template)
  expect(checks.map((entry) => entry.message)).toEqual([
    'Aim has no words yet.',
    'Method has 5 of 200 words.',
    'Method: [2] has no source.',
    'Photos: figure 1 has no caption.',
  ])
  expect(checks.find((entry) => entry.captionIndex !== undefined)?.fieldId).toBe('photos')
  // The check only reads the document.
  expect(doc.values.method).toBe('One [1]. Two [2]. Three.')
  expect(doc.images.photos[0]!.caption).toBe(' ')

  // A finished page has nothing to fix.
  const done = {
    ...doc,
    values: { aim: 'A clear aim with enough words in it.', method: 'One [1]. Two [1].' },
    images: { photos: [{ imageId: 'i1', blockId: 'block-a', caption: 'A radish' }] },
  }
  const roomy = {
    ...template,
    fields: [{ id: 'aim', label: 'Aim', type: 'long', required: true }],
  } as unknown as Template
  expect(handInChecks(report, { ...done, values: { aim: 'A clear aim.' } }, roomy)).toEqual([])
})

test('an empty field says so, and a photo without a caption warns', () => {
  const template = {
    id: 'notes',
    name: 'Notes',
    purpose: '',
    style: 'plain',
    marginMm: 20,
    parts: [],
    fields: [
      { id: 'text', label: 'Text', type: 'long', hint: '', required: true },
      { id: 'rows', label: 'Rows', type: 'table', hint: '', columns: ['A'] },
      { id: 'photo', label: 'Photo', type: 'image', hint: '' },
    ],
  } as unknown as Template
  const doc = {
    templateId: 'notes',
    title: '',
    header: { name: '', date: '', course: '' },
    values: {},
    tables: {},
    images: {},
    citations: [],
    checklist: {},
  }
  expect(fieldNote(doc, template, 'text')).toBe('Not written yet')
  expect(fieldNote(doc, template, 'rows')).toBe('No rows yet')
  expect(fieldNote(doc, template, 'photo')).toBe('No photo yet')

  // A photo saves with an empty caption, and the note asks for one.
  const blank = { ...doc, images: { photo: [{ imageId: 'i1', blockId: 'b', caption: ' ' }] } }
  expect(fieldNote(blank, template, 'photo')).toBe('Add a caption')
  expect(
    fieldNote(
      { ...blank, images: { photo: [{ imageId: 'i1', blockId: 'b', caption: 'Leaf' }] } },
      template,
      'photo',
    ),
  ).toBe('')
  // The note only reads the document, so the empty value is still saved as empty.
  expect(blank.values).toEqual({})
})

test('a quote is short enough to fit, and keeps its number', () => {
  const long = `The red bed grew faster than the blue bed ${'and the leaves were wider '.repeat(20)}`
  const quote = quoteFor(long, 'Heading', 3)
  expect(quote.endsWith('" [3]')).toBe(true)
  expect(quote.length).toBeLessThan(260)
  expect(quote).toContain('…')
  // A short snippet is left as it is, and a missing one falls back to the heading.
  expect(quoteFor('A short line', 'Heading', 2)).toBe('"A short line" [2]')
  expect(quoteFor(undefined, 'The heading', 4)).toBe('"The heading" [4]')
  // The number survives the cut, so a cell or caption still cites the source.
  expect(/\[3\]/.test(quote)).toBe(true)
})

test('a long caption and a long cell keep all their words when saved', () => {
  const template = {
    id: 'long',
    name: 'Long',
    purpose: '',
    style: 'plain',
    marginMm: 20,
    parts: [],
    fields: [
      { id: 'note', label: 'Note', type: 'long', hint: '' },
      { id: 'rows', label: 'Rows', type: 'table', hint: '', columns: ['What'] },
    ],
  } as unknown as Template
  const caption = `Red bed on day nine. ${'A long caption line. '.repeat(20)}[1]`
  const cell = `Cotton bed with a quoted source. ${'More words here. '.repeat(20)}[2]`
  const doc = readDocument(
    {
      templateId: 'long',
      title: 'A report',
      values: { note: 'The red bed grew faster.' },
      tables: { rows: [[cell]] },
      images: { note: [{ imageId: 'i1', blockId: 'b1', caption }] },
      citations: ['b1', 'b2'],
    },
    template,
  )
  expect(doc).not.toBeNull()
  expect(doc!.images.note![0]!.caption).toBe(caption)
  expect(doc!.tables.rows![0]![0]).toBe(cell)
  expect(doc!.images.note![0]!.caption.endsWith('[1]')).toBe(true)
})

test('a citation inside a table cell or a caption counts as a used source', () => {
  const template = {
    id: 'evidence',
    name: 'Evidence',
    purpose: '',
    style: 'plain',
    marginMm: 20,
    parts: [],
    fields: [
      { id: 'rows', label: 'Data', type: 'table', hint: '', columns: ['What', 'Count'] },
      { id: 'photo', label: 'Photo', type: 'image', hint: '' },
      { id: 'note', label: 'Note', type: 'long', hint: '' },
    ],
  } as unknown as Template
  const doc = {
    templateId: 'evidence',
    title: '',
    header: { name: '', date: '', course: '' },
    values: {},
    tables: { rows: [['Cotton bed [1]', '18']] },
    images: { photo: [{ imageId: 'i1', blockId: 'b2', caption: 'Red bed on day nine [2]' }] },
    citations: ['b1', 'b2'],
    checklist: {},
  }
  const blocks = [
    { id: 'b1', sourceName: 'Map one' },
    { id: 'b2', sourceName: 'Map two' },
  ] as unknown as Block[]

  // The field text holds the cells and the caption, so the field line can see them.
  expect(fieldText(doc, 'rows')).toBe('\nCotton bed [1]\n18')
  expect(fieldText(doc, 'photo')).toBe('\nRed bed on day nine [2]')
  // Both sources print, in the order the student first cited them.
  expect(citedBlocks({ blocks }, doc).map((entry) => entry.number)).toEqual([1, 2])
  // A caption with no [number] does not count.
  const quiet = { ...doc, images: { photo: [{ imageId: 'i1', blockId: 'b2', caption: 'Red bed' }] } }
  expect(citedBlocks({ blocks }, quiet).map((entry) => entry.number)).toEqual([1])
  expect(template.fields).toHaveLength(3)

  // The field line sees a citation that sits only in the field's caption.
  const words = { ...doc, values: { note: 'The red bed grew faster.' } }
  expect(fieldNote(words, template, 'note')).toBe('No source here yet')
  expect(
    fieldNote(
      { ...words, images: { note: [{ imageId: 'i1', blockId: 'b1', caption: 'Red bed [1]' }] } },
      template,
      'note',
    ),
  ).toBe('')
})

test('a source box keeps search data apart from the student words', () => {
  const template = {
    id: 'source-box',
    name: 'Source box',
    purpose: '',
    style: 'plain',
    marginMm: 20,
    parts: [],
    fields: [
      { id: 'note', label: 'Note', type: 'long', hint: '' },
      { id: 'photo', label: 'Photo', type: 'image', hint: '' },
    ],
  } as unknown as Template
  const doc = readDocument(
    {
      title: 'Draft',
      values: { note: 'My own words [1].' },
      citations: ['b1'],
      sourceBoxes: [
        {
          id: 's1',
          blockId: 'b1',
          fieldId: 'note',
          kind: 'text',
          title: 'Source title',
          text: 'Source words [2]',
          sourceName: 'Example',
          url: 'https://example.test/page',
          number: 1,
          x: 40,
          y: 25,
          w: 44,
        },
        {
          id: 's2',
          blockId: 'b2',
          fieldId: 'missing',
          kind: 'photo',
          title: 'Gone field',
          text: '',
          sourceName: 'Example',
          url: '',
          number: 2,
          x: 10,
          y: 80,
          w: 30,
        },
      ],
    },
    template,
  )!
  expect(doc.sourceBoxes).toHaveLength(1)
  expect(doc.sourceBoxes![0]).toMatchObject({
    fieldId: 'note',
    kind: 'text',
    number: 1,
    x: 40,
    y: 25,
    w: 44,
  })
  // The source box text is not student writing and does not cite a source.
  expect(documentWords(doc, template)).toBe(4)
  expect([...usedCitationNumbers(doc)]).toEqual([1])
  expect(fieldIsEmpty(doc, template.fields[0]!)).toBe(false)

  // A field with only a source box is still empty for the student.
  const onlyBox = readDocument(
    {
      sourceBoxes: [
        {
          id: 's3',
          blockId: 'b1',
          fieldId: 'note',
          kind: 'text',
          title: 'Source title',
          text: 'Source words [1]',
          sourceName: 'Example',
          url: '',
          number: 1,
        },
      ],
    },
    template,
  )!
  // An old box with no place on the page gets a safe default.
  expect(onlyBox.sourceBoxes![0]!.w).toBe(44)
  expect(Number.isFinite(onlyBox.sourceBoxes![0]!.x)).toBe(true)
  expect(Number.isFinite(onlyBox.sourceBoxes![0]!.y)).toBe(true)
  expect(fieldIsEmpty(onlyBox, template.fields[0]!)).toBe(true)
  expect(documentWords(onlyBox, template)).toBe(0)
  // A box that is too wide or too far out is pulled back onto the page.
  const pulled = readDocument(
    { sourceBoxes: [{ id: 's4', blockId: 'b1', fieldId: 'note', kind: 'text', title: '', text: '', sourceName: '', url: '', number: 1, x: 95, y: 900, w: 120 }] },
    template,
  )!
  expect(pulled.sourceBoxes![0]).toMatchObject({ x: 10, y: 500, w: 90 })
  expect([...usedCitationNumbers(onlyBox)]).toEqual([])
  // The box prints with a clear Source label.
  expect(documentMarkdown(onlyBox, template, [])).toContain('Source [1] — not your words')
  // A save conflict names the source boxes when they differ.
  const diffs = fieldDiffs(doc, { ...doc, sourceBoxes: [] }, template)
  expect(diffs.find((entry) => entry.fieldId === '__source_boxes__')?.status).toBe(
    'mine-only',
  )
})

test('a number and a date are checked, and a bad entry still saves', () => {
  const template = {
    id: 'checks',
    name: 'Checks',
    purpose: '',
    style: 'plain',
    marginMm: 20,
    parts: [],
    fields: [
      { id: 'year', label: 'Year', type: 'number', hint: '' },
      { id: 'seen', label: 'Seen', type: 'date', hint: '' },
    ],
  } as unknown as Template
  const base = {
    templateId: 'checks',
    title: '',
    header: { name: '', date: '', course: '' },
    values: {},
    tables: {},
    images: {},
    citations: [],
    checklist: {},
  }
  const withValues = (values: Record<string, string>) => ({ ...base, values })

  // A good number and a good date get no check message; only the citation
  // reminder, because the test words hold no [number].
  expect(fieldNote(withValues({ year: '2.1', seen: '12 March 2026' }), template, 'year')).toBe(
    'No source here yet',
  )
  expect(fieldNote(withValues({ year: '2.1', seen: '12 March 2026' }), template, 'seen')).toBe(
    'No source here yet',
  )
  expect(fieldNote(withValues({ seen: '2026-03-12' }), template, 'seen')).toBe('No source here yet')

  // A bad entry gets one short note, and the words stay as typed.
  const bad = withValues({ year: 'abc', seen: '2.1.1.1' })
  expect(fieldNote(bad, template, 'year')).toBe('Use a number, for example 2.1')
  expect(fieldNote(withValues({ year: '2.1.1' }), template, 'year')).toBe(
    'Use a number, for example 2.1',
  )
  expect(fieldNote(bad, template, 'seen')).toBe('Use a date, for example 12 March 2026')
  expect(bad.values).toEqual({ year: 'abc', seen: '2.1.1.1' })
})

test('a template copy keeps the moved boxes that the editor saved', async () => {
  const fields = [{ id: 'aim', label: 'Aim', type: 'long', hint: 'What?', words: 40 }]
  const parts = [
    { id: 'title', type: 'title', label: 'Title', xMm: 30, yMm: 40, wMm: 175, hMm: 20, align: 'left', fontSize: 20, bold: true },
    { id: 'name', type: 'nameBlock', label: 'Name', xMm: 20, yMm: 70, wMm: 170, hMm: 15, align: 'left', fontSize: 10, bold: false },
  ]
  const saved = await call('/api/templates', 'mover', 'POST', {
    name: 'Moved lab',
    fields,
    parts,
    marginMm: 20,
  })
  expect(saved.status).toBe(201)
  const id = ((await saved.json()) as { template: { id: string } }).template.id
  const list = (await (await call('/api/templates', 'mover')).json()) as {
    templates: { id: string; parts: { type: string; xMm: number; yMm: number }[] }[]
  }
  const again = list.templates.find((entry) => entry.id === id)!
  expect(again.parts[0]).toMatchObject({ type: 'title', xMm: 30, yMm: 40 })
  expect(again.parts[1]).toMatchObject({ type: 'nameBlock', yMm: 70 })
  await call(`/api/templates/${id}`, 'mover', 'DELETE')
})

test('templates offer the built-ins and keep a copy for one account', async () => {
  const list = (await (await call('/api/templates', 'writer')).json()) as {
    templates: { id: string; name: string; fields: unknown[] }[]
  }
  expect(list.templates.some((entry) => entry.id === 'lab')).toBe(true)
  expect(list.templates.some((entry) => entry.id === 'blank')).toBe(true)
  expect(list.templates.find((entry) => entry.id === 'lab')!.fields.length).toBeGreaterThan(4)

  const copy = await call('/api/templates', 'writer', 'POST', {
    name: 'My science write-up',
    purpose: 'A shorter lab form.',
    style: 'school',
    marginMm: 20,
    parts: [],
    fields: [
      { id: 'aim', label: 'Aim', type: 'long', hint: 'What are you testing?', words: 40 },
      { id: 'data', label: 'Data', type: 'table', hint: 'Counts.', columns: ['Trial', 'Value'] },
    ],
  })
  expect(copy.status).toBe(201)
  const made = (await copy.json()) as { template: { id: string; name: string } }
  expect(made.template.name).toBe('My science write-up')

  const mine = (await (await call('/api/templates', 'writer')).json()) as {
    templates: { id: string }[]
  }
  expect(mine.templates.some((entry) => entry.id === made.template.id)).toBe(true)
  const other = (await (await call('/api/templates', 'nobody')).json()) as {
    templates: { id: string }[]
  }
  expect(other.templates.some((entry) => entry.id === made.template.id)).toBe(false)
  expect(
    (
      await call(`/api/templates/${made.template.id}`, 'nobody', 'PATCH', {
        name: 'Stolen',
        fields: [{ id: 'a', label: 'A', type: 'long' }],
      })
    ).status,
  ).toBe(404)

  // A field type the app does not know is refused.
  expect(
    (
      await call('/api/templates', 'writer', 'POST', {
        name: 'Bad',
        fields: [{ id: 'a', label: 'A', type: 'video' }],
      })
    ).status,
  ).toBe(400)

  expect((await call(`/api/templates/${made.template.id}`, 'writer', 'DELETE')).status).toBe(200)
})

test('the print style puts a page number on every sheet', async () => {
  const css = await Bun.file('src/client/builder.css').text()
  expect(css).toContain('@bottom-center')
  expect(css).toContain("counter(page) ' of ' counter(pages)")
  // A4 and the page margins stay as they are.
  expect(css).toContain('size: A4')
  expect(css).toContain('margin: 16mm 14mm')
})

test('a report keeps your own notes, apart from the printed text', async () => {
  webResults = [
    {
      title: 'Note source',
      url: 'https://notes.example/page',
      snippet: 'A source for notes.',
      publishedAt: null,
    },
  ]
  const search = (await (
    await call('/api/searches', 'noter', 'POST', { fields })
  ).json()) as SearchBody
  const made = (await (
    await call('/api/reports', 'noter', 'POST', { searchId: search.search.id })
  ).json()) as { report: { id: string } }

  const saved = await call(`/api/reports/${made.report.id}`, 'noter', 'PATCH', {
    notes: 'Check the sources.\nAsk about the date.',
  })
  expect(saved.status).toBe(200)
  const got = (await (
    await call(`/api/reports/${made.report.id}`, 'noter')
  ).json()) as { report: { notes?: string; blocks: unknown[] } }
  expect(got.report.notes).toBe('Check the sources.\nAsk about the date.')
  expect(got.report.blocks).toHaveLength(1)
  const listed = (await (await call('/api/reports', 'noter')).json()) as {
    reports: { id: string; hasNotes?: boolean }[]
  }
  expect(listed.reports.find((entry) => entry.id === made.report.id)?.hasNotes).toBe(true)

  // Another browser cannot read the notes.
  expect((await call(`/api/reports/${made.report.id}`, 'bob')).status).toBe(404)
  // A report without a template still does not take written fields.
  expect(
    (
      await call(`/api/reports/${made.report.id}`, 'noter', 'PATCH', {
        document: { values: {} },
      })
    ).status,
  ).toBe(400)

  // Clearing the notes removes the mark on the list.
  await call(`/api/reports/${made.report.id}`, 'noter', 'PATCH', { notes: '  ' })
  const cleared = (await (
    await call(`/api/reports/${made.report.id}`, 'noter')
  ).json()) as { report: { notes?: string } }
  expect(cleared.report.notes).toBeUndefined()
  const listedAgain = (await (await call('/api/reports', 'noter')).json()) as {
    reports: { id: string; hasNotes?: boolean }[]
  }
  expect(
    listedAgain.reports.find((entry) => entry.id === made.report.id)?.hasNotes,
  ).toBeUndefined()
})

test('a report with a template starts empty and keeps only the student text', async () => {
  webResults = [
    {
      title: 'Radish light study',
      url: 'https://lab.example/radish',
      snippet: 'Blue light gave taller plants.',
      publishedAt: null,
    },
  ]
  const search = (await (
    await call('/api/searches', 'scribe', 'POST', { fields })
  ).json()) as SearchBody
  const made = await call('/api/reports', 'scribe', 'POST', {
    searchId: search.search.id,
    name: 'Radish trial',
    templateId: 'lab',
  })
  expect(made.status).toBe(201)
  const created = (await made.json()) as {
    report: {
      id: string
      templateId: string
      document: {
        values: Record<string, string>
        tables: Record<string, string[][]>
        citations: string[]
      }
    }
  }
  expect(created.report.templateId).toBe('lab')
  // The student starts with empty fields, not words from the app.
  expect(Object.values(created.report.document.values).every((value) => !value)).toBe(true)
  expect(created.report.document.tables.results).toBeTruthy()
  expect(created.report.document.citations).toEqual([])

  const document = created.report.document
  document.values.aim = 'Compare radish growth under blue and red light.'
  document.values.hypothesis = 'Blue light gives taller plants.'
  document.tables.results = [
    ['1', 'Blue', '12.4'],
    ['2', 'Red', '9.1'],
  ]
  document.citations = [search.search.blocks[0]!.id]
  document.values.analysis = 'Blue light gave 3.3 cm more [1].'

  const saved = await call(`/api/reports/${created.report.id}`, 'scribe', 'PATCH', {
    document,
  })
  expect(saved.status).toBe(200)

  const again = (await (
    await call(`/api/reports/${created.report.id}`, 'scribe')
  ).json()) as {
    report: {
      name: string
      document: { values: Record<string, string>; tables: Record<string, string[][]> }
    }
  }
  expect(again.report.document.values.aim).toContain('Compare')
  expect(again.report.document.tables.results).toEqual([
    ['1', 'Blue', '12.4'],
    ['2', 'Red', '9.1'],
  ])

  // A value that belongs to no field is dropped on the way in.
  await call(`/api/reports/${created.report.id}`, 'scribe', 'PATCH', {
    document: { ...document, values: { ...document.values, written: 'Not a field.' } },
  })
  const clean = (await (
    await call(`/api/reports/${created.report.id}`, 'scribe')
  ).json()) as { report: { document: { values: Record<string, string> } } }
  expect(clean.report.document.values.written).toBeUndefined()

  const listed = (await (await call('/api/reports', 'scribe')).json()) as {
    reports: { id: string; templateName?: string; words?: number }[]
  }
  const row = listed.reports.find((entry) => entry.id === created.report.id)
  expect(row?.templateName).toBe('Lab report')
  expect(row?.words).toBeGreaterThan(0)

  const versions = (await (
    await call(`/api/reports/${created.report.id}/versions`, 'scribe')
  ).json()) as { versions: { id: string }[] }
  expect(versions.versions.length).toBeGreaterThan(0)
  expect(
    (
      await call(
        `/api/reports/${created.report.id}/versions/${versions.versions[0]!.id}/restore`,
        'scribe',
        'POST',
        {},
      )
    ).status,
  ).toBe(200)
  expect(
    (
      await call(
        `/api/reports/${created.report.id}/versions/nothing`,
        'scribe',
        'POST',
        {},
      )
    ).status,
  ).toBe(404)

  const share = await call(`/api/reports/${created.report.id}/share`, 'scribe', 'POST', {})
  expect(share.status).toBe(200)
  const token = ((await share.json()) as { token: string }).token
  const open = await call(`/share/report/${token}`)
  expect(open.status).toBe(200)
  const shared = (await open.json()) as {
    report: { document: { values: Record<string, string> } }
    template: { id: string }
  }
  expect(shared.template.id).toBe('lab')
  expect(shared.report.document.values.aim).toContain('Compare')
  expect((await call('/share/report/nothing')).status).toBe(404)
})

test('an invite email sends the app link to one address', async () => {
  sent.length = 0
  const ok = await call('/api/invite', 'alice', 'POST', { to: 'friend@example.com' })
  expect(ok.status).toBe(200)
  expect(sent.at(-1)).toMatchObject({ to: 'friend@example.com' })
  expect(sent.at(-1)!.subject).toContain('Research Assistant')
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

  // The override includes every block, rated or not, in search order.
  const every = await call('/api/reports', 'guide', 'POST', {
    searchIds: [first.search.id, third.search.id],
    name: 'Mushrooms with all blocks',
    includeAll: true,
  })
  expect(every.status).toBe(201)
  const all = (await every.json()) as {
    report: {
      blocks: { url: string; stars: number; section?: string }[]
    }
  }
  expect(all.report.blocks.map((block) => block.url)).toEqual([
    'https://fungi.example/alaska',
    'https://other.example/page',
  ])
  expect(all.report.blocks.map((block) => block.stars)).toEqual([5, 0])
  expect(all.report.blocks.map((block) => block.section)).toEqual([
    'Mushrooms',
    'Unrated search',
  ])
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

test('a device photo stays private, works in a share link, and goes with its report', async () => {
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const made = await call('/api/reports', 'device-owner', 'POST', {
    templateId: 'research',
    name: 'Device photo',
  })
  expect(made.status).toBe(201)
  const created = (await made.json()) as {
    report: { id: string; document: Record<string, unknown> }
  }
  const upload = await call('/api/report-images', 'device-owner', 'POST', {
    reportId: created.report.id,
    data: `data:image/png;base64,${png}`,
    type: 'image/png',
    name: 'dot.png',
  })
  expect(upload.status).toBe(201)
  const { imageId } = (await upload.json()) as { imageId: string }

  // Another workspace cannot upload into this report or read its photo.
  expect(
    (
      await call('/api/report-images', 'device-other', 'POST', {
        reportId: created.report.id,
        data: `data:image/png;base64,${png}`,
        type: 'image/png',
      })
    ).status,
  ).toBe(404)
  expect((await call(`/api/images/${imageId}`, 'device-owner')).status).toBe(200)
  expect((await call(`/api/images/${imageId}`, 'device-other')).status).toBe(404)

  // Bad base64 is refused cleanly, and SVG is not accepted.
  expect(
    (
      await call('/api/report-images', 'device-owner', 'POST', {
        reportId: created.report.id,
        data: 'data:image/png;base64,====',
        type: 'image/png',
      })
    ).status,
  ).toBe(400)
  const svg = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
  ).toString('base64')
  expect(
    (
      await call('/api/report-images', 'device-owner', 'POST', {
        reportId: created.report.id,
        data: `data:image/svg+xml;base64,${svg}`,
        type: 'image/svg+xml',
      })
    ).status,
  ).toBe(415)

  // Save the photo in the report document and open a share link.
  const document = {
    ...created.report.document,
    images: { question: [{ imageId, blockId: 'device', caption: 'My photo' }] },
  }
  expect(
    (await call(`/api/reports/${created.report.id}`, 'device-owner', 'PATCH', { document })).status,
  ).toBe(200)
  const share = await call(
    `/api/reports/${created.report.id}/share`,
    'device-owner',
    'POST',
    {},
  )
  const { token } = (await share.json()) as { token: string }
  const shared = await call(`/share/image/${token}/${imageId}`)
  expect(shared.status).toBe(200)
  expect(shared.headers.get('content-type')).toBe('image/png')

  // Another report cannot use its own share link to read this owner's photo.
  const otherMade = await call('/api/reports', 'device-other', 'POST', {
    templateId: 'research',
    name: 'Other report',
  })
  const otherReport = (
    (await otherMade.json()) as { report: { id: string; document: Record<string, unknown> } }
  ).report
  await call(`/api/reports/${otherReport.id}`, 'device-other', 'PATCH', {
    document: {
      ...otherReport.document,
      images: { question: [{ imageId, blockId: 'device', caption: '' }] },
    },
  })
  const otherShare = await call(
    `/api/reports/${otherReport.id}/share`,
    'device-other',
    'POST',
    {},
  )
  const otherToken = ((await otherShare.json()) as { token: string }).token
  expect((await call(`/share/image/${otherToken}/${imageId}`)).status).toBe(404)

  // Deleting the report removes the photo and closes the share link.
  expect((await call(`/api/reports/${created.report.id}`, 'device-owner', 'DELETE')).status).toBe(
    200,
  )
  expect((await call(`/api/images/${imageId}`, 'device-owner')).status).toBe(404)
  expect((await call(`/share/image/${token}/${imageId}`)).status).toBe(404)
  expect((await call(`/share/report/${token}`)).status).toBe(404)
  await call(`/api/reports/${otherReport.id}`, 'device-other', 'DELETE')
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

test('a pasted page becomes blocks, with the documents it links to', async () => {
  const realFetch = globalThis.fetch
  const asked: string[] = []
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    asked.push(String(input))
    return new Response(
      `<!doctype html><html><head><title>Harbour care</title></head><body>
       <script>badThing()</script><nav>Menu</nav>
       <p>Water quality in the harbour is good.</p>
       <a href="/files/report.pdf">Full report (PDF)</a>
       <a href="https://data.example.nz/counts.csv">Counts</a>
       <a href="https://example.org/other">Other page</a>
       </body></html>`,
      { headers: { 'content-type': 'text/html; charset=utf-8' } },
    )
  }) as typeof fetch
  try {
    const response = await call('/api/searches', 'reader', 'POST', {
      fields: {
        ...fields,
        text: '',
        linkMode: 'page',
        link: 'https://example.org/harbour',
      },
    })
    expect(response.status).toBe(201)
    const body = (await response.json()) as SearchBody & { message: string }
    expect(asked).toEqual(['https://example.org/harbour'])
    expect(body.search.blocks).toHaveLength(3)
    expect(body.search.blocks[0]!.url).toBe('https://example.org/harbour')
    expect(body.search.blocks.map((block) => block.url)).toContain(
      'https://example.org/files/report.pdf',
    )
    expect(body.search.blocks.map((block) => block.url)).toContain(
      'https://data.example.nz/counts.csv',
    )
    expect(body.search.blocks.map((block) => block.url)).not.toContain(
      'https://example.org/other',
    )
    expect(body.message).toBe('Read Harbour care. 2 linked documents added.')

    // One page has no next page.
    const more = await call(`/api/searches/${body.search.id}/more`, 'reader', 'POST', {
      count: 10,
    })
    expect(more.status).toBe(400)
    expect(((await more.json()) as { error: string }).error).toContain('one page')
  } finally {
    globalThis.fetch = realFetch
  }
})

test('a private or broken address is refused before any fetch', async () => {
  for (const link of ['http://127.0.0.1/admin', 'http://localhost:8080/x', 'file:///etc/passwd']) {
    const response = await call('/api/searches', 'reader', 'POST', {
      fields: { ...fields, text: '', linkMode: 'page', link },
    })
    expect(response.status).toBe(400)
    expect(((await response.json()) as { error: string }).error).toContain('not allowed')
  }
})

test('a pasted site limits the search to that site', async () => {
  webResults = [
    {
      title: 'Council water report',
      url: 'https://www.council.govt.nz/water',
      snippet: 'Water quality data.',
      publishedAt: null,
    },
    {
      title: 'Harbour blog',
      url: 'https://blog.example/water',
      snippet: 'A walk by the water.',
      publishedAt: null,
    },
  ]
  askedSearch.current = null
  const made = (await (
    await call('/api/searches', 'site-link', 'POST', {
      fields: {
        ...fields,
        linkMode: 'site',
        link: 'https://www.council.govt.nz/water',
      },
    })
  ).json()) as SearchBody
  expect(asked().includeDomains).toEqual(['www.council.govt.nz'])
  expect(made.search.blocks).toHaveLength(1)
  expect(made.search.blocks[0]!.url).toBe('https://www.council.govt.nz/water')
  expect(made.search.fields).toMatchObject({ linkMode: 'site' })
})

test('an address is read only when it is a public page', () => {
  expect(safeAddress('https://example.org/a')).toBeInstanceOf(URL)
  expect(safeAddress('example.org/a')?.hostname).toBe('example.org')
  for (const bad of ['', 'not a link', 'http://10.0.0.5/x', 'http://[::1]/x', 'ftp://example.org/f'])
    expect(safeAddress(bad)).toBeNull()

  const html = `<p>Harbour <b>water</b> is clean &amp; clear.</p>
    <nav>Menu</nav><script>bad()</script><style>.a{}</style>`
  expect(textFromHtml(html)).toBe('Harbour water is clean & clear.')

  const links = documentsFromHtml(
    `<a href="/one.pdf">First report</a>
     <a href="https://data.example/files/two.docx">Second report</a>
     <a href="#top">Top</a><a href="mailto:x@example.org">Mail</a>
     <a href="/photo.jpg">Photo</a><a href="/one.pdf">Again</a>`,
    'https://example.org/page',
  )
  expect(links).toEqual([
    { url: 'https://example.org/one.pdf', title: 'First report' },
    { url: 'https://data.example/files/two.docx', title: 'Second report' },
  ])

  const seeds = pageSeeds({
    title: 'Harbour care',
    text: 'Water quality in the harbour is good.',
    url: 'https://example.org/harbour',
    documents: [{ url: 'https://example.org/report.pdf', title: 'Report' }],
  })
  expect(seeds).toHaveLength(2)
  expect(seeds[0]!.items[0]!.snippet).toContain('Water quality')
})

test('the website scope and the match switch reach the search request', async () => {
  webResults = [
    {
      title: 'Council water report',
      url: 'https://council.govt.nz/water',
      snippet: 'Water quality data.',
      publishedAt: null,
    },
    {
      title: 'School water study',
      url: 'https://school.ac.nz/water',
      snippet: 'Students tested the stream.',
      publishedAt: null,
    },
    {
      title: 'Harbour blog',
      url: 'https://blog.example/water',
      snippet: 'A walk by the water.',
      publishedAt: null,
    },
  ]

  // Trusted only: Exa gets the allow list, and only trusted pages stay.
  askedSearch.current = null
  const trusted = (await (
    await call('/api/searches', 'scope', 'POST', {
      fields: { ...fields, sites: 'trusted', match: 'words' },
    })
  ).json()) as SearchBody
  expect(asked().includeDomains).toEqual([
    '*.gov',
    '*.edu',
    '*.govt.nz',
    '*.ac.nz',
    '*.school.nz',
    '*.ac.uk',
    '*.edu.au',
  ])
  expect(asked().type).toBe('keyword')
  expect(trusted.search.blocks.map((block) => block.sourceName)).toEqual([
    'council.govt.nz',
    'school.ac.nz',
  ])
  // The choice stays with the saved search.
  expect(trusted.search.fields.sites).toBe('trusted')
  expect(trusted.search.fields.match).toBe('words')

  // All sites: no allow list, and the blog comes back.
  askedSearch.current = null
  const wider = (await (
    await call('/api/searches', 'scope', 'POST', { fields: { ...fields } })
  ).json()) as SearchBody
  expect(asked().includeDomains).toBeUndefined()
  expect(asked().type).toBe('neural')
  expect(wider.search.blocks).toHaveLength(3)
  expect(wider.search.blocks.map((block) => block.sourceName)).toContain('blog.example')

  // No Wikipedia: Exa gets an exclude list.
  askedSearch.current = null
  await call('/api/searches', 'scope', 'POST', {
    fields: { ...fields, sites: 'nowiki' },
  })
  expect(asked().excludeDomains).toEqual(['wikipedia.org', '*.wikipedia.org'])
  expect(asked().includeDomains).toBeUndefined()
})

test('Show 10 more keeps the website scope and the match switch', async () => {
  webResults = [
    {
      title: 'Council water report',
      url: 'https://council.govt.nz/water',
      snippet: 'Water quality data.',
      publishedAt: null,
    },
    {
      title: 'School water study',
      url: 'https://school.ac.nz/water',
      snippet: 'Students tested the stream.',
      publishedAt: null,
    },
    {
      title: 'Harbour blog',
      url: 'https://blog.example/water',
      snippet: 'A walk by the water.',
      publishedAt: null,
    },
  ]
  const made = (await (
    await call('/api/searches', 'scope-more', 'POST', {
      fields: { ...fields, sites: 'trusted', match: 'words', count: 5 },
    })
  ).json()) as SearchBody
  expect(made.search.blocks).toHaveLength(2)

  webResults = [
    ...webResults,
    {
      title: 'University water data',
      url: 'https://university.edu/water',
      snippet: 'A water data set.',
      publishedAt: null,
    },
  ]
  askedSearch.current = null
  const more = await call(`/api/searches/${made.search.id}/more`, 'scope-more', 'POST', {
    count: 5,
  })
  expect(more.status).toBe(200)
  const body = (await more.json()) as { search: SearchBody['search']; added: number }
  expect(asked().includeDomains).toBeDefined()
  expect(asked().type).toBe('keyword')
  expect(body.added).toBe(1)
  expect(body.search.blocks.map((block) => block.sourceName)).toContain(
    'university.edu',
  )
  expect(body.search.blocks.map((block) => block.sourceName)).not.toContain(
    'blog.example',
  )
})

test('a date range reaches the search request', async () => {
  webResults = []
  askedSearch.current = null
  await call('/api/searches', 'dates', 'POST', {
    fields: { ...fields, from: '2025-12-14', to: '2026-12-14' },
  })
  expect(asked().from).toBe('2025-12-14')
  expect(asked().to).toBe('2026-12-14')
})

test('news, papers and PDF files ask Exa for their own shelf', async () => {
  const asked: (string | undefined)[] = []
  const real = providers.search
  providers.search = async (_query, options) => {
    asked.push(options.category)
    return []
  }
  try {
    for (const kind of ['news', 'papers', 'pdf'] as const)
      await call('/api/searches', 'shelf', 'POST', { fields: { ...fields, kind } })
  } finally {
    providers.search = real
  }
  expect(asked).toEqual(['news', 'research paper', 'pdf'])
})

test('Show 10 more adds only the blocks the search does not have', async () => {
  webResults = Array.from({ length: 8 }, (_, index) => ({
    title: `Harbour page ${index + 1}`,
    url: `https://more.example/page-${index + 1}`,
    snippet: `Water note ${index + 1}.`,
    publishedAt: null,
  }))
  const created = (await (
    await call('/api/searches', 'more', 'POST', { fields: { ...fields, count: 5 } })
  ).json()) as SearchBody
  expect(created.search.blocks).toHaveLength(5)

  const more = await call(`/api/searches/${created.search.id}/more`, 'more', 'POST', {
    count: 5,
  })
  expect(more.status).toBe(200)
  const body = (await more.json()) as {
    search: SearchBody['search']
    added: number
    message: string
  }
  expect(body.added).toBe(3)
  expect(body.search.blocks).toHaveLength(8)
  // The five old pages stay once each.
  expect(new Set(body.search.blocks.map((block) => block.url)).size).toBe(8)
  expect(body.message).toBe('Added 3 more sources.')
})

test('Wikipedia articles and Open Library books become blocks', () => {
  const articles = parseWiki({
    query: {
      search: [
        {
          title: 'Kelp forest',
          snippet: 'A <span class="searchmatch">kelp</span> &amp; fish',
          pageid: 12,
        },
      ],
    },
  })
  expect(articles).toHaveLength(1)
  expect(articles[0]!.pageUrl).toBe('https://en.wikipedia.org/wiki/Kelp_forest')
  expect(articles[0]!.snippet).toBe('A kelp & fish')
  expect(articles[0]!.sourceName).toBe('wikipedia.org')

  const books = parseBooks({
    docs: [
      {
        key: '/works/OL1W',
        title: 'The Sea Around Us',
        author_name: ['Rachel Carson'],
        first_publish_year: 1951,
        number_of_pages_median: 240,
      },
      // A record that is not a book work is left out.
      { key: '/subjects/sea', title: 'Sea' },
    ],
  })
  expect(books).toHaveLength(1)
  expect(books[0]!.pageUrl).toBe('https://openlibrary.org/works/OL1W')
  expect(books[0]!.snippet).toBe('By Rachel Carson · 1951 · 240 pages')
  expect(books[0]!.year).toBe(1951)
})

test('a place search has no second page', async () => {
  webResults = [
    {
      title: 'Harbour',
      url: 'https://place.example/harbour',
      snippet: 'A place.',
      publishedAt: null,
    },
  ]
  const created = (await (
    await call('/api/searches', 'pages', 'POST', { fields })
  ).json()) as SearchBody
  await call(`/api/searches/${created.search.id}`, 'pages', 'PATCH', { name: 'Keep' })
  expect(created.search.blocks).toHaveLength(1)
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

test('a map search can name only a place, and a web search cannot', async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = (async () =>
    new Response('not found', { status: 404 })) as unknown as typeof fetch
  try {
    const withPlace = await call('/api/searches', 'alice', 'POST', {
      fields: {
        ...fields,
        kind: 'oldmaps',
        text: '',
        names: '',
        location: 'Alexandria Virginia',
        from: '',
        to: '',
        count: 5,
      },
    })
    expect(withPlace.status).toBe(201)
    const answer = (await withPlace.json()) as { message: string }
    expect(answer.message).toContain('old map')

    const refused = await call('/api/searches', 'alice', 'POST', {
      fields: { ...fields, kind: 'web', text: '', location: 'Alexandria Virginia' },
    })
    expect(refused.status).toBe(400)
    const refusedBody = (await refused.json()) as { error: string }
    expect(refusedBody.error).toContain('a place')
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

    // A bare year range is kept and named in the reply.
    const yearRange = await call('/api/searches', 'alice', 'POST', {
      fields: {
        ...fields,
        kind: 'oldmaps',
        text: 'Alexandria Virginia',
        from: '1880',
        to: '1930',
        count: 5,
      },
    })
    expect(yearRange.status).toBe(201)
    const yearBody = (await yearRange.json()) as {
      search: { fields: { from: string; to: string } }
    }
    expect(yearBody.search.fields.from).toBe('1880')
    expect(yearBody.search.fields.to).toBe('1930')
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

test('old map queries drop map and collection words, then try shorter place words', () => {
  expect(oldMapQueries('Find historical map collections of Ketchikan, Alaska.')).toEqual([
    'Ketchikan Alaska',
  ])
  expect(oldMapQueries('collections of Ketchikan Alaska')).toEqual(['Ketchikan Alaska'])
  expect(oldMapQueries('Sanborn fire insurance map of Alexandria, Virginia')).toEqual([
    'Alexandria Virginia',
  ])
  expect(oldMapQueries('digitized historical maps of Ketchikan Alaska')).toEqual([
    'Ketchikan Alaska',
  ])
  expect(oldMapQueries('online archives of Ketchikan Alaska')).toEqual([
    'online Ketchikan Alaska',
    'Ketchikan Alaska',
  ])
  expect(oldMapQueries('old maps of water quality in Ketchikan Alaska')).toEqual([
    'water quality in Ketchikan Alaska',
    'Ketchikan Alaska',
  ])
  expect(oldMapQueries('Ketchikan Alaska')).toEqual(['Ketchikan Alaska'])
})

test('an old map search retries with shorter place words when sources find nothing', async () => {
  const realFetch = globalThis.fetch
  const asked: string[] = []
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input)
    asked.push(decodeURIComponent(url))
    if (url.includes('upload.wikimedia.org'))
      return new Response(
        Uint8Array.from(
          atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
          (char) => char.charCodeAt(0),
        ),
        { headers: { 'content-type': 'image/png' } },
      )
    // The first query still has an extra word, so every source finds nothing.
    const filler = decodeURIComponent(url).includes('online')
    if (url.includes('commons.wikimedia.org'))
      return Response.json({
        query: {
          pages: filler
            ? []
            : [
                {
                  title: 'File:Map of Ketchikan, Alaska, 1910.jpg',
                  imageinfo: [
                    {
                      thumburl: 'https://upload.wikimedia.org/ketchikan-map.jpg',
                      descriptionurl:
                        'https://commons.wikimedia.org/wiki/File:Map_of_Ketchikan,_Alaska,_1910.jpg',
                      extmetadata: {
                        DateTimeOriginal: { value: '1910-01-01' },
                      },
                    },
                  ],
                },
                {
                  title: 'File:Sanborn Fire Insurance Map from Ketchikan, 1927, Sheet 1.jpg',
                  imageinfo: [
                    {
                      thumburl: 'https://upload.wikimedia.org/ketchikan.jpg',
                      descriptionurl:
                        'https://commons.wikimedia.org/wiki/File:Sanborn_Fire_Insurance_Map_from_Ketchikan,_1927,_Sheet_1.jpg',
                      extmetadata: {
                        DateTimeOriginal: { value: '1927-01-01' },
                      },
                    },
                  ],
                },
              ],
        },
      })
    if (url.includes('advancedsearch.php')) return Response.json({ response: { docs: [] } })
    if (url.includes('loc.gov')) return Response.json({ results: [] })
    return new Response('not found', { status: 404 })
  }) as typeof fetch

  try {
    const response = await call('/api/searches', 'alice', 'POST', {
      fields: {
        ...fields,
        kind: 'oldmaps',
        // This sentence keeps an extra word, so the first cleaned query still fails.
        text: 'online archives of Ketchikan, Alaska',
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
      search: { blocks: { heading: string; sourceName: string }[] }
    }
    // "archives of" is removed, the extra word fails first, then the place works.
    expect(asked.some((url) => url.includes('archives of'))).toBe(false)
    const commonsAsked = asked.filter((url) => url.includes('commons.wikimedia.org'))
    expect(commonsAsked.some((url) => url.includes('old map online Ketchikan Alaska'))).toBe(true)
    expect(commonsAsked.some((url) => url.includes('old map Ketchikan Alaska'))).toBe(true)
    // Sanborn is not forced into the Commons query.
    expect(commonsAsked.every((url) => !url.includes('sanborn fire insurance map'))).toBe(true)
    // The Library of Congress uses its general maps collection.
    const locAsked = asked.filter((url) => url.includes('loc.gov'))
    expect(locAsked.length).toBeGreaterThan(0)
    expect(locAsked.every((url) => url.includes('loc.gov/maps/'))).toBe(true)
    expect(locAsked.every((url) => !url.includes('sanborn-maps'))).toBe(true)
    // The Internet Archive also searches general maps, not only Sanborn.
    const archiveAsked = asked.filter((url) => url.includes('advancedsearch.php'))
    expect(archiveAsked.length).toBeGreaterThan(0)
    expect(archiveAsked.every((url) => url.includes('description:(map)'))).toBe(true)
    expect(archiveAsked.every((url) => !url.includes('title:(sanborn)'))).toBe(true)
    expect(body.search.blocks).toHaveLength(2)
    const headings = body.search.blocks.map((block) => block.heading)
    expect(headings.some((heading) => heading.includes('Map of Ketchikan'))).toBe(true)
    expect(headings.some((heading) => heading.includes('Sanborn'))).toBe(true)
    expect(body.message).toContain('Found 2 old maps')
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
