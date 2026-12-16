import { expect, test } from 'bun:test'
import { buildFieldsFromText } from '../src/shared/searchBuilder'
import { buildQuery } from '../src/shared/searchQuery'
import { emptySearchFields, type SearchFields } from '../src/shared/types'

test('Build search fills kind, words, dates, ignore words and trusted sites', () => {
  const result = buildFieldsFromText(
    'recent news about harbour water quality, not boats, since 2024, only .gov',
  )
  expect(result.fields).toMatchObject({
    kind: 'news',
    text: 'harbour water quality',
    exclude: 'boats',
    sites: 'trusted',
    from: '2024-01-01',
    to: '',
    match: 'meaning',
    linkMode: 'off',
  })
  const fields: SearchFields = { ...emptySearchFields, ...result.fields }
  expect(buildQuery(fields)).toBe('news about harbour water quality\n-boats')
})

test('Build search fills labels, include words, exact match and quoted phrases', () => {
  const result = buildFieldsFromText(
    'harbour water name: Jane Smith; location: Auckland; include: quality; exclude: boats, ads; exact words "harbour report"',
  )
  expect(result.fields).toMatchObject({
    kind: 'web',
    text: 'harbour water',
    names: 'Jane Smith',
    location: 'Auckland',
    include: 'quality, harbour report',
    exclude: 'boats, ads',
    match: 'words',
  })
})

test('Build search reads a web address for a site or a page', () => {
  const site = buildFieldsFromText('water quality https://example.org/report')
  expect(site.fields).toMatchObject({
    text: 'water quality',
    link: 'https://example.org/report',
    linkMode: 'site',
  })
  const page = buildFieldsFromText('read this page https://example.org/report')
  expect(page.fields).toMatchObject({
    text: '',
    link: 'https://example.org/report',
    linkMode: 'page',
  })
})

test('Build search reads date windows and old map years', () => {
  const range = buildFieldsFromText('water quality since 2020 before 2024')
  expect(range.fields).toMatchObject({
    text: 'water quality',
    from: '2020-01-01',
    to: '2023-12-31',
  })
  const year = buildFieldsFromText('water quality in 2022')
  expect(year.fields).toMatchObject({
    text: 'water quality',
    from: '2022-01-01',
    to: '2022-12-31',
  })
  const recent = buildFieldsFromText('water quality past year', {
    now: new Date(Date.UTC(2026, 11, 15)),
  })
  expect(recent.fields).toMatchObject({
    text: 'water quality',
    from: '2025-12-15',
    to: '2026-12-15',
  })
  const oldMaps = buildFieldsFromText('old maps before 1930')
  expect(oldMaps.fields).toMatchObject({
    kind: 'oldmaps',
    to: '1929',
  })
  const maps = buildFieldsFromText('maps of Auckland')
  expect(maps.fields).toMatchObject({
    kind: 'maps',
    text: 'Auckland',
  })
  const mapCollection = buildFieldsFromText(
    'Find historical map collections of Ketchikan, Alaska.',
  )
  expect(mapCollection.fields).toMatchObject({
    kind: 'web',
    text: 'historical map collections of Ketchikan Alaska',
    from: '',
    to: '',
  })
  const oldMapOf = buildFieldsFromText('Find historical maps of Ketchikan, Alaska.')
  expect(oldMapOf.fields).toMatchObject({
    kind: 'oldmaps',
    text: 'Ketchikan Alaska',
  })
  const bad = buildFieldsFromText('water quality after 2024-13-01')
  expect(bad.fields.from).toBe('')
})

test('Build search keeps Web when topic words only look like types', () => {
  for (const [input, text] of [
    ['Find paper industry water use', 'paper industry water use'],
    ['Find film industry in Wellington', 'film industry in Wellington'],
    ['Find image processing methods', 'image processing methods'],
    ['Find book report tips', 'book report tips'],
    ['Find historical map collections of Ketchikan, Alaska.', 'historical map collections of Ketchikan Alaska'],
  ]) {
    const result = buildFieldsFromText(input)
    expect(result.fields.kind).toBe('web')
    expect(result.fields.text).toBe(text)
  }
})

test('Build search respects kind switches and Wikipedia exclusion', () => {
  const result = buildFieldsFromText('news about harbour water, no wikipedia', {
    allowed: {
      images: true,
      videos: true,
      maps: true,
      oldmaps: true,
      news: false,
      papers: true,
      pdf: true,
      wiki: true,
      books: true,
    },
  })
  expect(result.fields.kind).toBe('web')
  expect(result.fields.sites).toBe('nowiki')
  expect(result.fields.text).toBe('news about harbour water')
  expect(result.notes.join(' ')).toContain('news search is turned off')
})
