import { useEffect, useRef, useState } from 'react'
import type {
  Block,
  ReportSummary,
  Search,
  SearchFields,
  SearchKind,
  SearchSummary,
  Session,
} from '../shared/types'
import { emptySearchFields } from '../shared/types'
import { buildFieldsFromText } from '../shared/searchBuilder'
import { buildQuery, plainQuery } from '../shared/searchQuery'
import { jsonPatch, jsonPost, jsonPut, request } from './api'
import { readDocument, readImage, type UploadedImage } from './extract'
import { WriteTab } from './WriteTab'
import type { Settings } from './settings'

type Sort = 'stars' | 'newest' | 'unrated'

const kindHint: Record<SearchKind, string> = {
  web: '',
  images: 'Finds openly licensed photos by the words you type. Each photo becomes a block.',
  videos: 'Finds free films from the Internet Archive.',
  maps: 'Finds places on OpenStreetMap.',
  oldmaps:
    'Finds general old maps from Wikimedia Commons, the Internet Archive and the Library of Congress. Sanborn maps are a bonus.',
  news: 'Finds recent news stories. The dates work here.',
  papers: 'Finds research papers and journal articles.',
  pdf: 'Finds PDF documents: handouts, reports and data sheets.',
  wiki: 'Finds Wikipedia articles. A quick start for a school topic.',
  books: 'Finds book records on Open Library: author, year and pages.',
}

const kindLabel: Record<SearchKind, string> = {
  web: 'web',
  images: 'images',
  videos: 'videos',
  maps: 'maps',
  oldmaps: 'old maps',
  news: 'news',
  papers: 'papers',
  pdf: 'PDF files',
  wiki: 'Wikipedia',
  books: 'books',
}

/** Kinds that the Exa service answers: the ones with the refine controls. */
const exaKinds: SearchKind[] = ['web', 'news', 'papers', 'pdf']

const isoDay = (date: Date) => date.toISOString().slice(0, 10)

/** Today, and the same day one year ago, as the date fields write them. */
const pastYearRange = () => {
  const to = new Date()
  const from = new Date()
  from.setFullYear(from.getFullYear() - 1)
  return { from: isoDay(from), to: isoDay(to) }
}

/** Kinds that can bring ten more blocks into the same search. */
const moreKinds: SearchKind[] = [
  'web',
  'news',
  'papers',
  'pdf',
  'images',
  'videos',
  'wiki',
  'books',
]

/** Pick a page size that fits the window, so the list needs no scroll. */
const pageSizeFor = (width: number, height: number) =>
  width < 600 ? 1 : height >= 1000 ? 3 : 2

/** A film's playable page on the Internet Archive. */
const archiveEmbedOf = (url: string): string => {
  const match = /archive\.org\/details\/([^/?#]+)/.exec(url)
  return match ? `https://archive.org/embed/${match[1]}` : ''
}

/** The poster picture of a film on the Internet Archive. */
const archiveThumbOf = (url: string): string => {
  const match = /archive\.org\/details\/([^/?#]+)/.exec(url)
  return match ? `https://archive.org/services/img/${match[1]}` : ''
}

/** A small map around the place in an OpenStreetMap link. */
const mapEmbedOf = (url: string): string => {
  const lat = Number(/mlat=(-?[\d.]+)/.exec(url)?.[1])
  const lon = Number(/mlon=(-?[\d.]+)/.exec(url)?.[1])
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return ''
  const step = 0.02
  const box = [lon - step, lat - step, lon + step, lat + step]
    .map((value) => value.toFixed(4))
    .join('%2C')
  return `https://www.openstreetmap.org/export/embed.html?bbox=${box}&layer=mapnik&marker=${lat}%2C${lon}`
}

const hostOf = (value: string): string => {
  try {
    return new URL(value).hostname.replace(/^www\./, '').toLowerCase()
  } catch {
    return ''
  }
}

/** The result a block came from: the one with the block's own address. */
const mainItem = (block: Block) =>
  block.items.find((item) => item.url === block.url) ?? block.items[0]

const sortBlocks = (blocks: Block[], sort: Sort): Block[] => {
  const copy = [...blocks]
  if (sort === 'newest') copy.sort((a, b) => b.createdAt - a.createdAt)
  else if (sort === 'unrated')
    copy.sort(
      (a, b) => Number(a.stars > 0) - Number(b.stars > 0) || b.updatedAt - a.updatedAt,
    )
  else copy.sort((a, b) => b.stars - a.stars || b.updatedAt - a.updatedAt)
  return copy
}

/** Photos found for a block, kept in this browser for a while. */
const PHOTO_KEEP_MS = 7 * 24 * 60 * 60 * 1000
const PHOTO_FRESH_MS = 10 * 60 * 1000
const photoKey = (blockId: string) => `search-blocks-photos:${blockId}`

type PhotoList = { at: number; images: { url: string; alt: string }[] }

function readPhotoList(blockId: string): PhotoList | null {
  try {
    const raw = localStorage.getItem(photoKey(blockId))
    if (!raw) return null
    const value = JSON.parse(raw) as { at?: unknown; images?: unknown }
    if (typeof value.at !== 'number' || !Array.isArray(value.images)) return null
    if (Date.now() - value.at > PHOTO_KEEP_MS) {
      localStorage.removeItem(photoKey(blockId))
      return null
    }
    const images = value.images
      .filter(
        (image): image is { url: string; alt?: unknown } =>
          !!image &&
          typeof image === 'object' &&
          typeof (image as { url?: unknown }).url === 'string',
      )
      .map((image) => ({
        url: image.url,
        alt: typeof image.alt === 'string' ? image.alt : '',
      }))
    return { at: value.at, images }
  } catch {
    return null
  }
}

function writePhotoList(blockId: string, images: { url: string; alt: string }[]) {
  try {
    localStorage.setItem(photoKey(blockId), JSON.stringify({ at: Date.now(), images }))
  } catch {
    // A full or blocked storage space must not stop the strip.
  }
}

/** Remove lists older than the keep time, so the space is not wasted. */
function tidyPhotoLists() {
  try {
    for (let index = localStorage.length - 1; index >= 0; index -= 1) {
      const key = localStorage.key(index)
      if (!key?.startsWith('search-blocks-photos:')) continue
      const value = JSON.parse(localStorage.getItem(key) ?? '{}') as { at?: unknown }
      if (typeof value.at !== 'number' || Date.now() - value.at > PHOTO_KEEP_MS)
        localStorage.removeItem(key)
    }
  } catch {
    // Ignore a storage that cannot be read.
  }
}

const shortDate = (value: number | null) =>
  value === null
    ? ''
    : new Date(value).toLocaleDateString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      })

/** A map or photo search can name only a place, with no search text. */
const placeSearch = (fields: SearchFields): boolean =>
  (fields.kind === 'maps' || fields.kind === 'oldmaps' || fields.kind === 'images') &&
  Boolean(fields.location.trim())

/** True when the search button can run with these fields. */
const searchReady = (fields: SearchFields): boolean =>
  Boolean(fields.text.trim()) ||
  placeSearch(fields) ||
  (fields.linkMode === 'page' && Boolean(fields.link.trim()))

export function Workspace({
  session,
  settings,
}: {
  session: Session
  settings: Settings
}) {
  const enabled = Boolean(session.user && session.database)
  const canSearch = Boolean(settings.exa) || session.keys.search
  const canImage = Boolean(settings.vision) || session.keys.image
  const [list, setList] = useState<SearchSummary[]>([])
  const [reports, setReports] = useState<ReportSummary[]>([])
  const [search, setSearch] = useState<Search | null>(null)
  const [fields, setFields] = useState<SearchFields>({ ...emptySearchFields })
  const [buildText, setBuildText] = useState('')
  const [buildNote, setBuildNote] = useState('')
  const [sort, setSort] = useState<Sort>('stars')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(() =>
    pageSizeFor(window.innerWidth, window.innerHeight),
  )
  const [moreFields, setMoreFields] = useState(false)
  const [view, setView] = useState<'search' | 'blocks' | 'write'>(() =>
    new URLSearchParams(window.location.search).get('view') === 'write'
      ? 'write'
      : 'search',
  )
  const [reportsOpen, setReportsOpen] = useState(false)
  const [guideOpen, setGuideOpen] = useState(false)
  const [confirmSearch, setConfirmSearch] = useState(false)
  const [confirmReport, setConfirmReport] = useState('')
  const [guideName, setGuideName] = useState('')
  const [guideIds, setGuideIds] = useState<string[]>([])
  const [guideAll, setGuideAll] = useState(false)
  const [busy, setBusy] = useState<'' | 'search' | 'image' | 'report' | 'more' | 'refine'>('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [undo, setUndo] = useState<Block | null>(null)
  const [editing, setEditing] = useState<{
    id: string
    heading: string
    note: string
    snippet: string
  } | null>(null)
  const [image, setImage] = useState<UploadedImage | null>(null)
  const [blockedSites, setBlockedSites] = useState<string[]>([])
  const [openPhoto, setOpenPhoto] = useState('')
  const [viewer, setViewer] = useState<Block | null>(null)
  const [viewerOpen, setViewerOpen] = useState(false)
  const [candidates, setCandidates] = useState<{ url: string; alt: string }[]>([])
  const [pickerBusy, setPickerBusy] = useState<'' | 'load' | 'save'>('')
  const [pickerError, setPickerError] = useState('')
  const [pasteUrl, setPasteUrl] = useState('')
  const undoTimer = useRef<number | null>(null)
  // Photos found once per block are kept, so the strip opens at once.
  const photoCache = useRef(new Map<string, PhotoList>())
  const photoRequest = useRef(0)

  async function loadList() {
    try {
      const result = await request<{ searches: SearchSummary[] }>('/api/searches')
      setList(result.searches)
      return result.searches
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load your searches.')
      return []
    }
  }

  async function loadBlocked() {
    try {
      const result = await request<{ sites: string[] }>('/api/filters')
      setBlockedSites(result.sites)
    } catch {
      // The block list is optional; searching still works without it.
    }
  }

  async function openViewer(block: Block) {
    setViewer(block)
    setViewerOpen(true)
  }

  const isBlocked = (block: Block) => {
    const host = hostOf(block.url)
    return blockedSites.some((site) => host === site || host.endsWith(`.${site}`))
  }

  async function toggleSite(block: Block) {
    const host = hostOf(block.url)
    if (!host) return
    const listed = blockedSites.find(
      (site) => host === site || host.endsWith(`.${site}`),
    )
    setError('')
    try {
      if (listed) {
        const result = await request<{ sites: string[] }>(
          `/api/filters?kind=site&value=${encodeURIComponent(listed)}`,
          { method: 'DELETE' },
        )
        setBlockedSites(result.sites)
        setNotice(`Unblocked ${listed}. New searches include it again.`)
      } else {
        const result = await request<{ sites: string[] }>(
          '/api/filters',
          jsonPost({ kind: 'site', value: host }),
        )
        setBlockedSites(result.sites)
        setNotice(`Blocked ${host}. New searches skip it. Change it in Settings.`)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not change the block list.')
    }
  }

  async function loadReports() {
    try {
      const result = await request<{ reports: ReportSummary[] }>('/api/reports')
      setReports(result.reports)
      return result.reports
    } catch {
      // The report list is a convenience; the workspace still works without it.
      return [] as ReportSummary[]
    }
  }

  function flushUndo() {
    if (undoTimer.current) {
      window.clearTimeout(undoTimer.current)
      undoTimer.current = null
    }
    const pending = undo
    setUndo(null)
    if (pending)
      void request(`/api/blocks/${pending.id}`, { method: 'DELETE' })
        .then(() => loadList())
        .catch(() => undefined)
  }

  async function loadSearch(id: string) {
    flushUndo()
    try {
      const result = await request<{ search: Search }>(`/api/searches/${id}`)
      setSearch(result.search)
      setFields({ ...emptySearchFields, ...result.search.fields })
      setBuildText('')
      setBuildNote('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not open that search.')
    }
  }

  useEffect(() => {
    tidyPhotoLists()
  }, [])

  useEffect(() => {
    if (!enabled) return
    void (async () => {
      const reportList = loadReports()
      void loadBlocked()
      const searches = await loadList()
      await reportList
      // A new workspace opens at the search, the gathering tool.
      if (searches[0]) await loadSearch(searches[0].id)
    })()
    return () => {
      if (undoTimer.current) window.clearTimeout(undoTimer.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled])

  useEffect(() => {
    setPage(1)
  }, [search?.id, sort])

  useEffect(() => {
    const apply = () => setPageSize(pageSizeFor(window.innerWidth, window.innerHeight))
    window.addEventListener('resize', apply)
    return () => window.removeEventListener('resize', apply)
  }, [])

  useEffect(() => {
    if (!undo) return
    const block = undo
    undoTimer.current = window.setTimeout(() => {
      undoTimer.current = null
      setUndo(null)
      void request(`/api/blocks/${block.id}`, { method: 'DELETE' })
        .then(() => loadList())
        .catch(() => setError('Could not delete that block. Reload to see the saved list.'))
    }, 5000)
    return () => {
      if (undoTimer.current) window.clearTimeout(undoTimer.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [undo])

  function newSearch() {
    flushUndo()
    setConfirmSearch(false)
    setSearch(null)
    setView('search')
    setFields({ ...emptySearchFields })
    setBuildText('')
    setBuildNote('')
    setImage(null)
    setNotice('')
    setError('')
  }

  function fillFromBuildText() {
    const raw = buildText.trim()
    if (!raw) return
    const result = buildFieldsFromText(raw, { allowed: session.allowed })
    setFields((current) => ({ ...current, ...result.fields }))
    if (
      result.fields.include ||
      result.fields.exclude ||
      result.fields.names ||
      result.fields.location ||
      result.fields.from ||
      result.fields.to ||
      result.fields.link
    )
      setMoreFields(true)
    setError('')
    const kind = result.fields.kind
    const notes = [
      kind !== 'web'
        ? `Find changed to ${kindLabel[kind]}. Change it if you want Web pages.`
        : '',
      ...result.notes,
    ].filter(Boolean)
    setBuildNote(notes.join(' ') || 'Fields filled. Edit any field before searching.')
  }

  /** A full date and a bare year do not mix, so keep only the part that fits. */
  function changeKind(kind: SearchKind) {
    return (current: SearchFields): SearchFields => {
      if (kind === 'oldmaps')
        return {
          ...current,
          kind,
          from: /^\d{4}-\d{2}-\d{2}$/.test(current.from) ? current.from.slice(0, 4) : current.from,
          to: /^\d{4}-\d{2}-\d{2}$/.test(current.to) ? current.to.slice(0, 4) : current.to,
        }
      return {
        ...current,
        kind,
        from: /^\d{4}$/.test(current.from) ? '' : current.from,
        to: /^\d{4}$/.test(current.to) ? '' : current.to,
      }
    }
  }

  async function runSearch(event: React.FormEvent) {
    event.preventDefault()
    if (!enabled || busy) return
    if (!searchReady(fields)) {
      setError('Add a search text, a place, or a page address to read.')
      return
    }
    setBusy('search')
    setError('')
    setNotice('')
    try {
      const result = await request<{ search: Search; message: string }>(
        '/api/searches',
        jsonPost({ fields }),
      )
      setSearch(result.search)
      setView('blocks')
      setNotice(result.message)
      await loadList()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The search failed.')
    } finally {
      setBusy('')
    }
  }

  async function refineSearch() {
    if (!search || busy) return
    setBusy('refine')
    setError('')
    setNotice('')
    try {
      const result = await request<{ search: Search; message: string }>(
        `/api/searches/${search.id}/refine`,
        { method: 'POST' },
      )
      setSearch(result.search)
      setNotice(result.message)
      await loadList()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not refine this search.')
    } finally {
      setBusy('')
    }
  }

  async function loadMore() {
    if (!search || busy) return
    setBusy('more')
    setError('')
    setNotice('')
    try {
      const result = await request<{ search: Search; message: string }>(
        `/api/searches/${search.id}/more`,
        jsonPost({ count: 10 }),
      )
      setSearch(result.search)
      setNotice(result.message)
      await loadList()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not fetch more results.')
    } finally {
      setBusy('')
    }
  }

  async function runImageSearch() {
    if (!enabled || busy || !image) {
      setError('Choose an image first.')
      return
    }
    setBusy('image')
    setError('')
    setNotice('')
    try {
      const result = await request<{ search: Search; message: string; stored: boolean }>(
        '/api/images',
        jsonPost({
          fields,
          imageBase64: image.data,
          imageType: image.type,
          imageName: image.name,
        }),
      )
      setSearch(result.search)
      setView('blocks')
      setNotice(
        result.stored
          ? result.message
          : `${result.message} The image was not saved because file storage is not set up.`,
      )
      await loadList()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The image search failed.')
    } finally {
      setBusy('')
    }
  }

  async function readFile(file: File | undefined) {
    if (!file) return
    setError('')
    try {
      const text = await readDocument(file)
      setFields((current) => ({
        ...current,
        documentName: file.name,
        documentText: text,
      }))
      setNotice(`Read ${text.length.toLocaleString()} characters from ${file.name}.`)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not read that file.')
    }
  }

  async function chooseImage(file: File | undefined) {
    if (!file) return
    setError('')
    try {
      setImage(await readImage(file))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not read that image.')
    }
  }

  async function patchBlock(
    id: string,
    patch: Partial<Pick<Block, 'stars' | 'note' | 'heading'>> & { snippet?: string },
  ) {
    setSearch((current) =>
      current
        ? {
            ...current,
            blocks: current.blocks.map((block) =>
              block.id === id ? { ...block, ...patch } : block,
            ),
          }
        : current,
    )
    try {
      const result = await request<{ block: Block }>(
        `/api/blocks/${id}`,
        jsonPatch(patch),
      )
      setSearch((current) =>
        current
          ? {
              ...current,
              blocks: current.blocks.map((block) =>
                block.id === id ? result.block : block,
              ),
            }
          : current,
      )
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save that change.')
    }
  }

  function removeBlock(block: Block) {
    if (undo && undo.id !== block.id) flushUndo()
    if (undoTimer.current) window.clearTimeout(undoTimer.current)
    setSearch((current) =>
      current
        ? { ...current, blocks: current.blocks.filter((item) => item.id !== block.id) }
        : current,
    )
    setUndo(block)
  }

  function undoDelete() {
    if (undoTimer.current) {
      window.clearTimeout(undoTimer.current)
      undoTimer.current = null
    }
    const block = undo
    setUndo(null)
    if (!block) return
    setSearch((current) =>
      current ? { ...current, blocks: [...current.blocks, block] } : current,
    )
  }

  async function deleteItem(blockId: string, itemId: string) {
    try {
      const result = await request<{ block: Block }>(
        `/api/blocks/${blockId}/items/${itemId}`,
        { method: 'DELETE' },
      )
      setSearch((current) =>
        current
          ? {
              ...current,
              blocks: current.blocks.map((block) =>
                block.id === blockId ? result.block : block,
              ),
            }
          : current,
      )
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not remove that link.')
    }
  }

  function replaceBlock(block: Block) {
    setSearch((current) =>
      current
        ? {
            ...current,
            blocks: current.blocks.map((item) => (item.id === block.id ? block : item)),
          }
        : current,
    )
  }

  async function openPicker(block: Block) {
    if (openPhoto === block.id) {
      photoRequest.current += 1
      setOpenPhoto('')
      return
    }
    const ticket = (photoRequest.current += 1)
    setOpenPhoto(block.id)
    setPasteUrl('')
    setPickerError('')
    const cached = photoCache.current.get(block.id) ?? readPhotoList(block.id)
    if (cached) {
      photoCache.current.set(block.id, cached)
      // Show the old list at once, then look again only when it is old.
      setCandidates(cached.images)
      setPickerBusy('')
    } else {
      setCandidates([])
      setPickerBusy('load')
    }
    if (cached && Date.now() - cached.at < PHOTO_FRESH_MS) return
    try {
      const result = await request<{ images: { url: string; alt: string }[] }>(
        `/api/pages/images?url=${encodeURIComponent(block.url)}`,
      )
      photoCache.current.set(block.id, { at: Date.now(), images: result.images })
      writePhotoList(block.id, result.images)
      if (ticket !== photoRequest.current) return
      setCandidates(result.images)
      if (!result.images.length)
        setPickerError('No photos found on this page. Paste an image link instead.')
    } catch (e) {
      if (ticket !== photoRequest.current) return
      if (!cached)
        setPickerError(e instanceof Error ? e.message : 'Could not read that page.')
    } finally {
      if (ticket === photoRequest.current) setPickerBusy('')
    }
  }

  async function saveImage(block: Block, url: string, alt = '') {
    if (!/^https?:\/\//i.test(url)) {
      setPickerError('Use a full image link that starts with http.')
      return
    }
    setPickerBusy('save')
    setPickerError('')
    try {
      const result = await request<{ block: Block }>(
        `/api/blocks/${block.id}/image`,
        jsonPut({ url, alt }),
      )
      replaceBlock(result.block)
      photoRequest.current += 1
      setOpenPhoto('')
      setNotice('Photo saved for this block.')
    } catch (e) {
      setPickerError(e instanceof Error ? e.message : 'Could not save that image.')
    } finally {
      setPickerBusy('')
    }
  }

  async function uploadPhoto(block: Block, file: File | undefined) {
    if (!file) return
    setError('')
    setPickerBusy('save')
    try {
      const picked = await readImage(file)
      const result = await request<{ block: Block }>(
        `/api/blocks/${block.id}/image`,
        jsonPut({ data: picked.data, type: picked.type, alt: picked.name }),
      )
      replaceBlock(result.block)
      setNotice('Photo saved from this computer.')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save that photo.')
    } finally {
      setPickerBusy('')
    }
  }

  async function removeImage(block: Block) {
    setPickerBusy('save')
    setPickerError('')
    try {
      const result = await request<{ block: Block }>(`/api/blocks/${block.id}/image`, {
        method: 'DELETE',
      })
      replaceBlock(result.block)
      photoRequest.current += 1
      setOpenPhoto('')
      setNotice('Photo removed.')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not remove that photo.')
    } finally {
      setPickerBusy('')
    }
  }

  async function buildReport() {
    if (!search || busy) return
    setBusy('report')
    setError('')
    try {
      const result = await request<{ report: { id: string } }>(
        '/api/reports',
        jsonPost({ searchId: search.id }),
      )
      window.location.href = `/report/${result.report.id}`
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not build the report.')
      setBusy('')
    }
  }

  async function deleteSearch(id: string) {
    setConfirmSearch(false)
    setError('')
    try {
      await request(`/api/searches/${id}`, { method: 'DELETE' })
      newSearch()
      await loadList()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not delete that search.')
    }
  }

  async function deleteReport(id: string) {
    setConfirmReport('')
    setError('')
    try {
      await request(`/api/reports/${id}`, { method: 'DELETE' })
      await loadReports()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not delete that report.')
    }
  }

  function openGuide() {
    setError('')
    setGuideName('')
    setGuideIds(search ? [search.id] : [])
    setGuideAll(false)
    setGuideOpen(true)
  }

  async function buildGuide() {
    if (busy || !guideIds.length || !guideName.trim()) return
    setBusy('report')
    setError('')
    try {
      const result = await request<{ report: { id: string } }>(
        '/api/reports',
        jsonPost({ searchIds: guideIds, name: guideName.trim(), includeAll: guideAll }),
      )
      window.location.href = `/report/${result.report.id}`
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not build the guide.')
      setBusy('')
    }
  }

  if (!session.user) {
    return (
      <main>
        <div className="intro">
          <img className="intro-mark" src="/icon.png" alt="" width={40} height={40} />
          <span className="eyebrow">Research Assistant</span>
          <h1>
            Rate the web.
            <br />
            Keep the good parts.
          </h1>
          <p>No account is needed. Your work is saved in this browser.</p>
        </div>
        <a className="button" href="/">
          Open the workspace
        </a>
        {session.mode === 'setup' && (
          <p className="notice">This app is still being set up. Please try again later.</p>
        )}
      </main>
    )
  }

  const refine = exaKinds.includes(fields.kind ?? 'web')
  const yearWindow = pastYearRange()
  const pastYear = fields.from === yearWindow.from && fields.to === yearWindow.to
  const kindNow = search?.fields.kind ?? 'web'
  const visible = sortBlocks(search?.blocks ?? [], sort)
  // A gallery scrolls, so it shows every result at once.
  const gallery = kindNow !== 'web'
  // A photo makes a block taller, so show one fewer block on a page.
  const perPage = gallery
    ? Math.max(1, visible.length)
    : visible.some((block) => block.image)
      ? Math.max(1, pageSize - 1)
      : pageSize
  const pages = Math.max(1, Math.ceil(visible.length / perPage))
  const current = Math.min(page, pages)
  const shown = visible.slice((current - 1) * perPage, current * perPage)
  const previewKind = fields.kind ?? 'web'
  const previewQuery =
    fields.linkMode === 'page' && fields.link.trim()
      ? `Read this page: ${fields.link.trim()}`
      : exaKinds.includes(previewKind)
        ? buildQuery(fields)
        : plainQuery(fields)
  const previewFilters: string[] = []
  if (previewKind !== 'web') previewFilters.push(`Find: ${kindLabel[previewKind]}`)
  if (fields.match === 'words') previewFilters.push('Match: exact words')
  if (fields.sites === 'trusted') previewFilters.push('Sites: trusted only')
  if (fields.sites === 'nowiki') previewFilters.push('Sites: except Wikipedia')
  if (fields.linkMode === 'site' && fields.link.trim())
    previewFilters.push(`Site: ${hostOf(fields.link) || fields.link.trim()}`)
  if (fields.from || fields.to)
    previewFilters.push(`Dates: ${fields.from || 'start'} to ${fields.to || 'now'}`)
  if (fields.documentName) previewFilters.push(`Document: ${fields.documentName}`)

  return (
    <main className="app">
      {session.mode === 'local' && (
        <p className="notice">Local preview. Published projects use your Freebuff account.</p>
      )}
      {session.mode === 'guest' && (
        <p className="notice">
          This browser only: your work is saved here, not to a Freebuff account. No
          sign-in is needed.
        </p>
      )}
      {!canSearch && (
        <p className="notice">
          {session.user && !session.owner
            ? 'The server keys belong to the site owner. Add your own search key in Settings.'
            : 'Web search needs a key. Open Settings and add your Exa key.'}
        </p>
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {notice && <p className="notice">{notice}</p>}

      <div className="view-tabs" role="tablist" aria-label="Workspace view">
        <button
          type="button"
          role="tab"
          aria-selected={view === 'search'}
          onClick={() => setView('search')}
        >
          Search
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === 'blocks'}
          onClick={() => setView('blocks')}
        >
          Blocks
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={view === 'write'}
          onClick={() => setView('write')}
        >
          Write
        </button>
      </div>

      {view === 'write' ? (
        <WriteTab />
      ) : (
      <div className={`workspace view-${view}`}>
        <aside className="panel fields-panel">
          <div className="panel-heading">
            <h2>Search fields</h2>
            <label className="inline find-kind">
              <span>Find</span>
              <select
                value={fields.kind ?? 'web'}
                                  onChange={(event) =>
                    setFields((current) => ({
                      ...current,
                      ...changeKind(event.target.value as SearchKind)(current),
                    }))
                  }
                >
                <option value="web">Web pages</option>
                {session.allowed.images && <option value="images">Images</option>}
                {session.allowed.videos && <option value="videos">Videos</option>}
                {session.allowed.maps && <option value="maps">Maps</option>}
                {session.allowed.oldmaps && (
                  <option value="oldmaps">Historical maps</option>
                )}
                {session.allowed.news && <option value="news">News</option>}
                {session.allowed.papers && <option value="papers">Research papers</option>}
                {session.allowed.pdf && <option value="pdf">PDF files</option>}
                {session.allowed.wiki && <option value="wiki">Wikipedia</option>}
                {session.allowed.books && <option value="books">Books</option>}
              </select>
            </label>
          </div>
          <form onSubmit={runSearch} className="fields">
            <div className="search-helper">
              <label className="field">
                <span>Build search from a sentence</span>
                <textarea
                  rows={2}
                  maxLength={600}
                  value={buildText}
                  disabled={!enabled || busy !== ''}
                  onChange={(event) => {
                    setBuildText(event.target.value)
                    setBuildNote('')
                  }}
                  placeholder="Example: news about harbour water quality, not boats, since 2024, only .gov"
                />
              </label>
              <div className="build-row">
                <button
                  type="button"
                  className="secondary"
                  disabled={!enabled || busy !== '' || !buildText.trim()}
                  onClick={fillFromBuildText}
                >
                  Build search
                </button>
                <span className="hint">Fills fields. Edit before searching.</span>
              </div>
              <p className="hint">
                Find stays on Web pages unless you type a clear type: news about,
                research paper, PDFs, photos of, videos of, maps of, old maps of, books
                about. Filters: "exact phrase", include:, not, since/before 2024, past
                year, only .gov, no wikipedia, exact words, name:, location:, web address.
              </p>
              {buildNote && (
                <p className="hint build-note" role="status">
                  {buildNote}
                </p>
              )}
            </div>
            <div className="query-preview" aria-live="polite">
              <span className="preview-label">Query preview</span>
              {previewQuery ? (
                <pre>{previewQuery}</pre>
              ) : (
                <p className="hint">Type words or use Build search to see the query.</p>
              )}
              {previewFilters.length > 0 && (
                <p className="hint">{previewFilters.join(' · ')}</p>
              )}
            </div>
            <label className="field">
              <span>Text</span>
              <textarea
                rows={2}
                maxLength={500}
                value={fields.text}
                disabled={!enabled || busy !== ''}
                onChange={(event) =>
                  setFields((current) => ({ ...current, text: event.target.value }))
                }
                placeholder="What do you want to find?"
              />
            </label>
            {refine && (
              <div className="refine">
                <div className="row">
                  <label className="field">
                    <span>Web address</span>
                    <input
                      value={fields.link}
                      maxLength={500}
                      disabled={!enabled || busy !== ''}
                      onChange={(event) =>
                        setFields((current) => ({ ...current, link: event.target.value }))
                      }
                      placeholder="https://example.org/report"
                    />
                  </label>
                  <label className="field">
                    <span>Use the address to</span>
                    <select
                      value={fields.linkMode}
                      disabled={!enabled || busy !== ''}
                      onChange={(event) =>
                        setFields((current) => ({
                          ...current,
                          linkMode: event.target.value as SearchFields['linkMode'],
                        }))
                      }
                    >
                      <option value="off">Nothing (search all sites)</option>
                      <option value="site">Search only this site</option>
                      <option value="page">Read this page and its links</option>
                    </select>
                  </label>
                </div>
                {fields.linkMode === 'page' && (
                  <p className="hint">
                    The page and the documents it links to become source blocks. Your words
                    stay your own.
                  </p>
                )}
                <div className="row">
                  <label className="field">
                    <span>Websites</span>
                    <select
                      value={fields.sites}
                      disabled={!enabled || busy !== ''}
                      onChange={(event) =>
                        setFields((current) => ({
                          ...current,
                          sites: event.target.value as SearchFields['sites'],
                        }))
                      }
                    >
                      <option value="all">All sites</option>
                      <option value="trusted">Trusted sites only (.gov, .edu)</option>
                      <option value="nowiki">All sites except Wikipedia</option>
                    </select>
                  </label>
                  <label className="field">
                    <span>Match</span>
                    <select
                      value={fields.match}
                      disabled={!enabled || busy !== ''}
                      onChange={(event) =>
                        setFields((current) => ({
                          ...current,
                          match: event.target.value as SearchFields['match'],
                        }))
                      }
                    >
                      <option value="meaning">Finds the meaning</option>
                      <option value="words">Finds the exact words</option>
                    </select>
                  </label>
                </div>
                <p className="hint">
                  {fields.match === 'words'
                    ? 'Uses your exact words.'
                    : 'Uses the meaning of your words.'}
                  {fields.sites === 'trusted'
                    ? ' Results come only from .gov and .edu sites.'
                    : fields.sites === 'nowiki'
                      ? ' Wikipedia is left out.'
                      : ''}
                </p>
              </div>
            )}
            <button
              type="button"
              className="link more-toggle"
              aria-expanded={moreFields}
              onClick={() => setMoreFields((open) => !open)}
            >
              {moreFields ? 'Fewer fields' : 'More fields…'}
            </button>
            <div className={moreFields ? 'more-fields open' : 'more-fields'}>
            {fields.kind !== 'web' && <p className="hint">{kindHint[fields.kind]}</p>}
            <div className="row">
              <label className="field">
                <span>Names</span>
                <input
                  value={fields.names}
                  maxLength={200}
                  onChange={(event) =>
                    setFields((current) => ({ ...current, names: event.target.value }))
                  }
                  placeholder="People or companies"
                />
              </label>
              <label className="field">
                <span>Locations</span>
                <input
                  value={fields.location}
                  maxLength={200}
                  onChange={(event) =>
                    setFields((current) => ({ ...current, location: event.target.value }))
                  }
                  placeholder="Cities, countries"
                />
              </label>
            </div>
            <div className="row">
              <label className="field">
                <span>Include keywords</span>
                <input
                  value={fields.include}
                  maxLength={200}
                  onChange={(event) =>
                    setFields((current) => ({ ...current, include: event.target.value }))
                  }
                  placeholder="comma, separated"
                />
              </label>
              <label className="field">
                <span>Ignore keywords</span>
                <input
                  value={fields.exclude}
                  maxLength={200}
                  onChange={(event) =>
                    setFields((current) => ({ ...current, exclude: event.target.value }))
                  }
                  placeholder="comma, separated"
                />
              </label>
            </div>
            <div className="row">
              <label className="field">
                <span>{fields.kind === 'oldmaps' ? 'From year' : 'From'}</span>
                <input
                  type={fields.kind === 'oldmaps' ? 'number' : 'date'}
                  min={fields.kind === 'oldmaps' ? 1500 : undefined}
                  max={fields.kind === 'oldmaps' ? 2100 : undefined}
                  placeholder={fields.kind === 'oldmaps' ? 'e.g. 1880' : undefined}
                  inputMode={fields.kind === 'oldmaps' ? 'numeric' : undefined}
                  maxLength={fields.kind === 'oldmaps' ? 4 : undefined}
                  value={fields.from}
                  onChange={(event) =>
                    setFields((current) => ({
                      ...current,
                      from:
                        current.kind === 'oldmaps'
                          ? event.target.value.replace(/\D/g, '').slice(0, 4)
                          : event.target.value,
                    }))
                  }
                />
              </label>
              <label className="field">
                <span>{fields.kind === 'oldmaps' ? 'To year' : 'To'}</span>
                <input
                  type={fields.kind === 'oldmaps' ? 'number' : 'date'}
                  min={fields.kind === 'oldmaps' ? 1500 : undefined}
                  max={fields.kind === 'oldmaps' ? 2100 : undefined}
                  placeholder={fields.kind === 'oldmaps' ? 'e.g. 1930' : undefined}
                  inputMode={fields.kind === 'oldmaps' ? 'numeric' : undefined}
                  maxLength={fields.kind === 'oldmaps' ? 4 : undefined}
                  value={fields.to}
                  onChange={(event) =>
                    setFields((current) => ({
                      ...current,
                      to:
                        current.kind === 'oldmaps'
                          ? event.target.value.replace(/\D/g, '').slice(0, 4)
                          : event.target.value,
                    }))
                  }
                />
              </label>
              <label className="field small">
                <span>Results</span>
                <select
                  value={fields.count}
                  onChange={(event) =>
                    setFields((current) => ({
                      ...current,
                      count: Number(event.target.value),
                    }))
                  }
                >
                  {[5, 10, 15, 20, 25].map((count) => (
                    <option key={count} value={count}>
                      {count}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            {refine && (
              <div className="date-shortcuts">
                <button
                  type="button"
                  className={pastYear ? 'chip on' : 'chip'}
                  aria-pressed={pastYear}
                  disabled={!enabled || busy !== ''}
                  onClick={() =>
                    setFields((current) => ({ ...current, ...pastYearRange() }))
                  }
                >
                  Past year
                </button>
                {(fields.from || fields.to) && (
                  <button
                    type="button"
                    className="link tiny"
                    onClick={() => setFields((current) => ({ ...current, from: '', to: '' }))}
                  >
                    Clear dates
                  </button>
                )}
                {pastYear && <span className="hint">From {yearWindow.from} to {yearWindow.to}</span>}
              </div>
            )}

            <div className="uploads">
              <label className="file">
                <span>Document (PDF, DOCX, TXT)</span>
                <input
                  type="file"
                  accept=".pdf,.docx,.txt,application/pdf,text/plain"
                  onChange={(event) => void readFile(event.target.files?.[0])}
                />
              </label>
              {fields.documentName && (
                <p className="hint">
                  {fields.documentName} · {fields.documentText.length.toLocaleString()} characters
                  <button
                    type="button"
                    className="link"
                    onClick={() =>
                      setFields((current) => ({
                        ...current,
                        documentName: '',
                        documentText: '',
                      }))
                    }
                  >
                    Remove
                  </button>
                </p>
              )}
              <label className="file">
                <span>Image (Google Vision)</span>
                <input
                  type="file"
                  accept="image/*"
                  onChange={(event) => void chooseImage(event.target.files?.[0])}
                />
              </label>
              <p className="hint">
                Vision finds pages that use the image. It does not search what the photo shows.
              </p>
              {!canImage && (
                <p className="hint warn">
                  Image search needs a Google Vision key in Settings.
                </p>
              )}
              {image && (
                <div className="image-preview">
                  <img src={image.data} alt={image.name} />
                  <div>
                    <p>{image.name}</p>
                    <button type="button" className="link" onClick={() => setImage(null)}>
                      Remove
                    </button>
                  </div>
                </div>
              )}
            </div>
            </div>

            <div className="actions">
              <button
                disabled={!enabled || busy !== '' || !searchReady(fields)}
              >
                {busy === 'search'
                  ? 'Searching…'
                  : fields.kind && fields.kind !== 'web'
                    ? `Search ${kindLabel[fields.kind]}`
                    : 'Search web'}
              </button>
              <button
                type="button"
                className="secondary"
                disabled={!enabled || busy !== '' || !image || !canImage}
                onClick={() => void runImageSearch()}
              >
                {busy === 'image' ? 'Searching image…' : 'Search with image'}
              </button>
            </div>
          </form>
        </aside>

        <section className="panel blocks">
          <div className="blocks-top">
            <div className="saved">
              <label className="inline">
                <span>Saved</span>
                <select
                  value={search?.id ?? ''}
                  onChange={(event) => {
                    if (event.target.value) void loadSearch(event.target.value)
                  }}
                >
                  <option value="">New search</option>
                  {list.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name} ({item.blockCount})
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" className="link" onClick={newSearch}>
                Clear
              </button>
              {search &&
                (confirmSearch ? (
                  <span className="confirm">
                    Delete this search?
                    <button
                      type="button"
                      className="link danger"
                      onClick={() => void deleteSearch(search.id)}
                    >
                      Delete
                    </button>
                    <button type="button" className="link" onClick={() => setConfirmSearch(false)}>
                      Keep
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="link danger"
                    onClick={() => setConfirmSearch(true)}
                  >
                    Delete
                  </button>
                ))}
            </div>
            <div className="toolbar">
              <label className="inline">
                <span>Sort</span>
                <select value={sort} onChange={(event) => setSort(event.target.value as Sort)}>
                  <option value="stars">Stars</option>
                  <option value="newest">Newest</option>
                  <option value="unrated">Unrated first</option>
                </select>
              </label>
              <button type="button" className="quiet" onClick={() => setReportsOpen(true)}>
                Reports ({reports.length})
              </button>
            </div>
          </div>

          <div className="report-bar">
            <span>
              {search
                ? `${search.blocks.length} ${search.blocks.length === 1 ? 'block' : 'blocks'} · ${search.blocks.filter((block) => block.stars > 0).length} rated`
                : 'Start a search to make blocks.'}
            </span>
            <div>
              <button
                type="button"
                className="secondary"
                disabled={!list.length || busy !== ''}
                onClick={openGuide}
              >
                Build guide
              </button>
              <button
                type="button"
                disabled={!search || busy !== '' || !search.blocks.length}
                onClick={() => void buildReport()}
              >
                {busy === 'report' ? 'Building…' : 'Build report'}
              </button>
            </div>
          </div>

          {search &&
            search.fields.linkMode !== 'page' &&
            moreKinds.includes(search.fields.kind ?? 'web') && (
            <div className="more-bar">
              {exaKinds.includes(search.fields.kind ?? 'web') && (
                <button
                  type="button"
                  className="secondary"
                  disabled={busy !== ''}
                  onClick={() => void refineSearch()}
                >
                  {busy === 'refine' ? 'Refining…' : 'Refine this search'}
                </button>
              )}
              <button
                type="button"
                className="secondary"
                disabled={busy !== ''}
                onClick={() => void loadMore()}
              >
                {busy === 'more' ? 'Loading…' : 'Show 10 more'}
              </button>
            </div>
          )}

          {!gallery && visible.length > perPage && (
            <div className="pager">
              <button
                type="button"
                className="quiet"
                disabled={current === 1}
                onClick={() => setPage(current - 1)}
              >
                ← Previous
              </button>
              <span>
                Page {current} of {pages}
              </span>
              <button
                type="button"
                className="quiet"
                disabled={current === pages}
                onClick={() => setPage(current + 1)}
              >
                Next →
              </button>
            </div>
          )}

          {!search ? (
            <div className="empty">
              <span aria-hidden="true">✳</span>
              <h3>No blocks yet.</h3>
              <p>Fill the fields and run a search.</p>
            </div>
          ) : !visible.length ? (
            <div className="empty">
              <span aria-hidden="true">✳</span>
              <h3>No blocks.</h3>
              <p>Try wider fields or fewer keywords.</p>
            </div>
          ) : gallery ? (
            <ul className="media-grid">
              {shown.map((block) => (
                <li key={block.id} className="media-card">
                  <button
                    type="button"
                    className={kindNow === 'maps' ? 'media-thumb map' : 'media-thumb'}
                    onClick={() => void openViewer(block)}
                    aria-label={`Open ${block.heading}`}
                  >
                    {block.image ? (
                      <img src={`/api/images/${block.image.id}`} alt={block.heading} />
                    ) : kindNow === 'videos' && archiveThumbOf(block.url) ? (
                      <img
                        src={archiveThumbOf(block.url)}
                        alt={block.heading}
                        onError={(event) => {
                          event.currentTarget.style.visibility = 'hidden'
                        }}
                      />
                    ) : kindNow === 'maps' && mapEmbedOf(block.url) ? (
                      <iframe
                        className="media-map"
                        src={mapEmbedOf(block.url)}
                        title={block.heading}
                        loading="lazy"
                        aria-hidden="true"
                        tabIndex={-1}
                      />
                    ) : (
                      <span className="media-placeholder">
                        {search.fields.kind === 'videos'
                          ? '▶'
                          : search.fields.kind === 'maps'
                            ? '⌖'
                            : '✳'}
                      </span>
                    )}
                    {search.fields.kind === 'videos' && (
                      <span className="play-badge">▶ Play</span>
                    )}
                  </button>
                  <div className="media-body">
                    <a
                      className="media-title"
                      href={block.url}
                      target="_blank"
                      rel="noreferrer noopener"
                    >
                      {block.heading}
                    </a>
                    <p className="media-source">{block.sourceName}</p>
                    <p className="media-caption">{block.items[0]?.snippet}</p>
                    <div className="media-foot">
                      <div className="stars" role="group" aria-label="Relevance">
                        {[1, 2, 3, 4, 5].map((value) => (
                          <button
                            key={value}
                            type="button"
                            className={value <= block.stars ? 'star on' : 'star'}
                            aria-label={`${value} ${value === 1 ? 'star' : 'stars'}`}
                            aria-pressed={value <= block.stars}
                            onClick={() =>
                              void patchBlock(block.id, {
                                stars: block.stars === value ? value - 1 : value,
                              })
                            }
                          >
                            ★
                          </button>
                        ))}
                      </div>
                      <button
                        type="button"
                        className="link tiny"
                        aria-pressed={isBlocked(block)}
                        onClick={() => void toggleSite(block)}
                      >
                        {isBlocked(block) ? 'Unblock' : 'Block site'}
                      </button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <ul className="block-list">
              {shown.map((block) => (
                <li key={block.id} className="block">
                  <div className="block-head">
                    <div>
                      <a
                        className="block-title"
                        href={block.url}
                        target="_blank"
                        rel="noreferrer noopener"
                      >
                        {block.heading}
                      </a>
                      <a
                        className="source"
                        href={block.url}
                        target="_blank"
                        rel="noreferrer noopener"
                      >
                        {block.sourceName} ↗
                      </a>
                    </div>
                    <div className="stars" role="group" aria-label="Relevance">
                      {[1, 2, 3, 4, 5].map((value) => (
                        <button
                          key={value}
                          type="button"
                          className={value <= block.stars ? 'star on' : 'star'}
                          aria-label={`${value} ${value === 1 ? 'star' : 'stars'}`}
                          aria-pressed={value <= block.stars}
                          onClick={() =>
                            void patchBlock(block.id, {
                              stars: block.stars === value ? value - 1 : value,
                            })
                          }
                        >
                          ★
                        </button>
                      ))}
                      <button
                        type="button"
                        className="link tiny"
                        onClick={() => void patchBlock(block.id, { stars: 0 })}
                      >
                        Clear
                      </button>
                    </div>
                  </div>

                  <ul className="items">
                    {block.items.map((item) => (
                      <li key={item.id}>
                        <div className="item-head">
                          {item.url === block.url ? (
                            <span className="item-title">{shortDate(item.publishedAt)}</span>
                          ) : (
                            <>
                              <a href={item.url} target="_blank" rel="noreferrer noopener">
                                {item.title}
                              </a>
                              <span className="item-title">{shortDate(item.publishedAt)}</span>
                            </>
                          )}
                        </div>
                        {item.snippet && <p className="snippet">{item.snippet}</p>}
                        {block.items.length > 1 && (
                          <button
                            type="button"
                            className="link tiny"
                            onClick={() => void deleteItem(block.id, item.id)}
                          >
                            Remove link
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>

                  {block.note && <p className="note">{block.note}</p>}

                  <div className="block-photo">
                    {block.image && (
                      <figure>
                        <img
                          src={`/api/images/${block.image.id}`}
                          alt={block.image.alt || block.heading}
                          loading="lazy"
                        />
                        <figcaption>
                          Photo:{" "}
                          <a
                            href={block.image.sourceUrl}
                            target="_blank"
                            rel="noreferrer noopener"
                          >
                            {block.image.sourceName}
                          </a>
                        </figcaption>
                      </figure>
                    )}
                    <div className="block-photo-actions">
                      <button
                        type="button"
                        className="link"
                        aria-expanded={openPhoto === block.id}
                        onClick={() => void openPicker(block)}
                      >
                        {openPhoto === block.id
                          ? 'Close photos'
                          : block.image
                            ? 'Change photo'
                            : 'Add photo'}
                      </button>
                      {block.image && openPhoto !== block.id && (
                        <button
                          type="button"
                          className="link danger"
                          onClick={() => void removeImage(block)}
                        >
                          Remove photo
                        </button>
                      )}
                    </div>
                  </div>

                  {openPhoto === block.id && (
                    <div className="photo-strip">
                      {pickerBusy === 'load' && (
                        <p className="hint">Looking for photos on {block.sourceName}…</p>
                      )}
                      {pickerError && (
                        <p role="alert" className="error">
                          {pickerError}
                        </p>
                      )}
                      {candidates.length > 0 && (
                        <div className="image-row">
                          {candidates.map((candidate) => (
                            <button
                              key={candidate.url}
                              type="button"
                              className="image-choice"
                              disabled={pickerBusy !== ''}
                              title={candidate.alt || 'Use this photo'}
                              onClick={() =>
                                void saveImage(block, candidate.url, candidate.alt)
                              }
                            >
                              <img
                                src={candidate.url}
                                alt={candidate.alt || 'Photo from the page'}
                                loading="lazy"
                              />
                            </button>
                          ))}
                        </div>
                      )}
                      <div className="photo-paste">
                        <input
                          value={pasteUrl}
                          onChange={(event) => setPasteUrl(event.target.value)}
                          placeholder="Or paste an image link: https://…"
                          aria-label="Image link"
                        />
                        <button
                          type="button"
                          className="secondary"
                          disabled={
                            pickerBusy !== '' || !/^https?:\/\//i.test(pasteUrl.trim())
                          }
                          onClick={() => void saveImage(block, pasteUrl.trim())}
                        >
                          {pickerBusy === 'save' ? 'Saving…' : 'Use link'}
                        </button>
                      </div>
                      <p className="hint">
                        One photo stays in this block. The report shows only that one.
                      </p>
                    </div>
                  )}

                  {editing?.id === block.id ? (
                    <div className="inline-editor">
                      <label className="field">
                        <span>Heading</span>
                        <input
                          value={editing.heading}
                          maxLength={300}
                          onChange={(event) =>
                            setEditing({ ...editing, heading: event.target.value })
                          }
                        />
                      </label>
                      <label className="field">
                        <span>Text from this result</span>
                        <textarea
                          rows={4}
                          maxLength={1200}
                          value={editing.snippet}
                          onChange={(event) =>
                            setEditing({ ...editing, snippet: event.target.value })
                          }
                        />
                      </label>
                      <p className="hint">
                        Fix a wrong word here. The report shows this text.
                      </p>
                      <label className="field">
                        <span>Note</span>
                        <textarea
                          rows={3}
                          maxLength={2000}
                          value={editing.note}
                          onChange={(event) =>
                            setEditing({ ...editing, note: event.target.value })
                          }
                        />
                      </label>
                      <label className="file">
                        <span>Your own photo</span>
                        <input
                          type="file"
                          accept="image/*"
                          disabled={pickerBusy !== ''}
                          onChange={(event) =>
                            void uploadPhoto(block, event.target.files?.[0])
                          }
                        />
                      </label>
                      <p className="hint">
                        Use a photo from this computer. It replaces the photo in the block.
                      </p>
                      <div className="actions">
                        <button
                          type="button"
                          onClick={() => {
                            void patchBlock(block.id, {
                              heading: editing.heading,
                              note: editing.note,
                              snippet: editing.snippet,
                            })
                            setEditing(null)
                          }}
                        >
                          Save
                        </button>
                        <button type="button" className="quiet" onClick={() => setEditing(null)}>
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : null}

                  <div className="block-actions">
                    <button
                      type="button"
                      className="link"
                      aria-pressed={isBlocked(block)}
                      onClick={() => void toggleSite(block)}
                    >
                      {isBlocked(block) ? 'Unblock site' : 'Block site'}
                    </button>
                    <button
                      type="button"
                      className="link"
                      onClick={() =>
                        setEditing({
                          id: block.id,
                          heading: block.heading,
                          note: block.note,
                          snippet: mainItem(block)?.snippet ?? '',
                        })
                      }
                    >
                      Edit
                    </button>
                    <button type="button" className="link danger" onClick={() => removeBlock(block)}>
                      Delete
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      )}

      {viewerOpen && viewer && (
        <div className="sheet" role="dialog" aria-modal="true" aria-label={viewer.heading}>
          <div className="sheet-card viewer-card">
            <div className="settings-head">
              <h2>{viewer.heading}</h2>
              <button
                type="button"
                className="quiet"
                onClick={() => setViewerOpen(false)}
              >
                Close
              </button>
            </div>
            <p className="hint">
              {viewer.sourceName} ·{" "}
              <a href={viewer.url} target="_blank" rel="noreferrer noopener">
                Open the source page
              </a>
            </p>
            {kindNow === 'videos' ? (
              archiveEmbedOf(viewer.url) ? (
                <iframe
                  className="viewer-frame"
                  src={archiveEmbedOf(viewer.url)}
                  title={viewer.heading}
                  allowFullScreen
                />
              ) : (
                <p className="hint">This film cannot play here. Use the source page.</p>
              )
            ) : kindNow === 'maps' ? (
              mapEmbedOf(viewer.url) ? (
                <iframe
                  className="viewer-frame"
                  src={mapEmbedOf(viewer.url)}
                  title={viewer.heading}
                />
              ) : (
                <p className="hint">This place has no map here. Use the source page.</p>
              )
            ) : viewer.image ? (
              <img
                className="viewer-image"
                src={`/api/images/${viewer.image.id}`}
                alt={viewer.heading}
              />
            ) : (
              <p className="hint">This result has no photo.</p>
            )}
            <p className="media-caption">{viewer.items[0]?.snippet}</p>
          </div>
        </div>
      )}

      {guideOpen && (
        <div className="sheet" role="dialog" aria-modal="true" aria-label="Build a guide">
          <div className="sheet-card">
            <h2>Build a guide</h2>
            <p className="hint">
              A guide puts the rated blocks from the searches you tick into one PDF. To use
              every block, even with 0 stars, tick Include all results.
            </p>
            <label className="field">
              <span>Title</span>
              <input
                value={guideName}
                maxLength={160}
                onChange={(event) => setGuideName(event.target.value)}
                placeholder="Mushrooms in Alaska"
              />
            </label>
            <ul className="check-list">
              {list.map((item) => (
                <li key={item.id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={guideIds.includes(item.id)}
                      onChange={(event) =>
                        setGuideIds((ids) =>
                          event.target.checked
                            ? [...ids, item.id]
                            : ids.filter((id) => id !== item.id),
                        )
                      }
                    />
                    <span>
                      {item.name} · {item.ratedCount} rated
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            <label className="check-toggle">
              <input
                type="checkbox"
                checked={guideAll}
                onChange={(event) => {
                  setGuideAll(event.target.checked)
                  setError('')
                }}
              />
              <span>Include all results (also unrated)</span>
            </label>
            {error && (
              <p role="alert" className="error">
                {error}
              </p>
            )}
            <div className="actions">
              <button
                type="button"
                disabled={!guideName.trim() || !guideIds.length || busy !== ''}
                onClick={() => void buildGuide()}
              >
                {busy === 'report' ? 'Building…' : 'Build guide'}
              </button>
              <button type="button" className="secondary" onClick={() => setGuideOpen(false)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {reportsOpen && (
        <div className="sheet" role="dialog" aria-modal="true" aria-label="Saved reports">
          <div className="sheet-card">
            <h2>Saved reports</h2>
            {reports.length ? (
              <ul className="report-list">
                {reports.map((report) => (
                  <li key={report.id}>
                    <a href={`/report/${report.id}`}>{report.name}</a>
                    <span>
                      {new Date(report.createdAt).toLocaleDateString()} · {report.blockCount}{' '}
                      {report.blockCount === 1 ? 'block' : 'blocks'}
                    </span>
                    {confirmReport === report.id ? (
                      <span className="confirm">
                        Delete?
                        <button
                          type="button"
                          className="link danger"
                          onClick={() => void deleteReport(report.id)}
                        >
                          Delete
                        </button>
                        <button type="button" className="link" onClick={() => setConfirmReport('')}>
                          Keep
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="link danger"
                        onClick={() => setConfirmReport(report.id)}
                      >
                        Delete
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="hint">No reports yet. Rate some blocks, then press Build report.</p>
            )}
            {error && (
              <p role="alert" className="error">
                {error}
              </p>
            )}
            <div className="actions">
              <button type="button" onClick={() => setReportsOpen(false)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {undo && (
        <div className="undo-bar" role="status">
          <span>Block removed.</span>
          <button type="button" onClick={undoDelete}>
            Undo
          </button>
        </div>
      )}

    </main>
  )
}
