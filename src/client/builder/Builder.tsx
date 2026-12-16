import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { Block, Report, SearchSummary } from '../../shared/types'
import type { EvidenceKind, Template, TemplateField } from '../../shared/templates'
import { allChecklist, totalTarget } from '../../shared/templates'
import { DocumentView, PageParts, SourceBoxCard, figureImageStyle, figureStyle } from './DocumentView'
import {
  RichField,
  insertRichText,
  serializeRich,
  toggleBlockRich,
  toggleInlineRich,
  type InlineStyleTag,
  type RichBlockKind,
} from './RichField'
import type {
  DocumentImage,
  FieldDiff,
  HandInCheck,
  ReportDocument,
  SourceBox,
} from '../../shared/document'
import {
  MAX_FIELD_CHARS,
  citationOf,
  citedBlocks,
  countWords,
  fieldDiffs,
  documentMarkdown,
  documentWords,
  fieldNote,
  fieldText,
  fieldWords,
  quoteFor,
  handInChecks,
  normalizeSourceBoxes,
  sourceBoxBottom,
  startedFields,
} from '../../shared/document'
import { ApiError, jsonPatch, jsonPost, request } from '../api'
import { readDocument, readImage } from '../extract'

/** The block id stored with a photo imported from the student's device. */
const DEVICE_BLOCK_ID = 'device'

type Version = { id: string; createdAt: number }

type SourceDrag = {
  id: string
  startX: number
  startY: number
  x: number
  y: number
  w: number
  paperWidth: number
  paperHeightPct: number
  boxHeightPct: number
  before: ReportDocument
}

const clone = (doc: ReportDocument): ReportDocument =>
  typeof structuredClone === 'function'
    ? structuredClone(doc)
    : (JSON.parse(JSON.stringify(doc)) as ReportDocument)

/** What kind of evidence a field asks for, in the student's words. */
const evidenceText: Record<Exclude<EvidenceKind, 'none'>, string> = {
  number: 'Evidence: add a source number, like [1].',
  quote: 'Evidence: add a short quotation with its number.',
  photo: 'Evidence: add a photo and type its caption.',
}

const clock = (value: number) =>
  new Date(value).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })

const diffLabels: Record<FieldDiff['status'], string> = {
  same: 'Same',
  differs: 'Differs',
  'mine-only': 'Only in your copy',
  'other-only': 'Only in the other copy',
}

export function Builder({ reportId }: { reportId: string }) {
  const [report, setReport] = useState<Report | null>(null)
  const [template, setTemplate] = useState<Template | null>(null)
  const [doc, setDoc] = useState<ReportDocument | null>(null)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [saving, setSaving] = useState(false)
  const [savedAt, setSavedAt] = useState<number | null>(null)
  const [saveError, setSaveError] = useState('')
  /** The newer copy on the server, when a save was refused. */
  const [conflict, setConflict] = useState<Report | null>(null)
  /** The other copy is open to read while the warning stands. */
  const [showOther, setShowOther] = useState(false)
  const [active, setActive] = useState('')
  /** The figure the student chose to edit, if any. */
  const [selectedImage, setSelectedImage] = useState<{ fieldId: string; index: number } | null>(
    null,
  )
  /** Notes waiting to be pasted into the chosen field. */
  const [pasteNotes, setPasteNotes] = useState('')
  /** Which device import is working, so two clicks do not overlap. */
  const [toolsBusy, setToolsBusy] = useState<'' | 'text' | 'photo'>('')
  /** The field whose cited sources are open, if any. */
  const [openCites, setOpenCites] = useState('')
  const [hints, setHints] = useState<Record<string, boolean>>({})
  const [searches, setSearches] = useState<SearchSummary[]>([])
  const [pickSearch, setPickSearch] = useState('')
  const [dragSource, setDragSource] = useState<SourceDrag | null>(null)
  const dragPushed = useRef(false)
  const [pane, setPane] = useState<'research' | 'write'>('write')
  const [more, setMore] = useState(false)
  const [checkOpen, setCheckOpen] = useState(false)
  const [share, setShare] = useState('')
  const [versions, setVersions] = useState<Version[]>([])
  const [undoStack, setUndoStack] = useState<ReportDocument[]>([])
  const refs = useRef<Record<string, HTMLDivElement | null>>({})
  const fieldRanges = useRef<Record<string, Range | null>>({})
  const cellRefs = useRef<Record<string, HTMLInputElement | null>>({})
  const captionRefs = useRef<Record<string, HTMLInputElement | null>>({})
  const docImportRef = useRef<HTMLInputElement | null>(null)
  const photoImportRef = useRef<HTMLInputElement | null>(null)
  const photoImportMode = useRef<'add' | 'replace'>('add')
  /** The newest document, so two quick clicks never lose the first change. */
  const latest = useRef<ReportDocument | null>(null)
  /**
   * The box the student last put a caret in: a field box, a table cell or a
   * figure caption. Cite and Quote put their words at that caret.
   */
  const caret = useRef<{
    kind: 'value' | 'cell' | 'caption'
    field: string
    start: number
    end: number
    row?: number
    column?: number
    index?: number
  } | null>(null)
  const ready = useRef(false)
  const dirty = useRef(false)
  /** The copy this page started from. A save only lands on that copy. */
  const serverAt = useRef(0)
  const timer = useRef<number | null>(null)
  /** The box being typed in, and when its last key arrived. */
  const typeBurst = useRef({ key: '', at: 0 })

  useEffect(() => {
    let live = true
    void (async () => {
      try {
        const [found, list, searchList] = await Promise.all([
          request<{ report: Report }>(`/api/reports/${reportId}`),
          request<{ templates: Template[] }>('/api/templates'),
          request<{ searches: SearchSummary[] }>('/api/searches').catch(() => ({
            searches: [] as SearchSummary[],
          })),
        ])
        if (!live) return
        const loaded = found.report
        setReport(loaded)
        setSearches(searchList.searches)
        if (!loaded.document) {
          setError('This report has no writing fields. Open it as notes instead.')
          return
        }
        const match =
          list.templates.find((entry) => entry.id === loaded.templateId) ??
          list.templates.find((entry) => entry.id === loaded.document?.templateId)
        if (!match) {
          setError('The template for this report is gone. Open it as notes instead.')
          return
        }
        setTemplate(match)
        const loadedDoc = { ...loaded.document, templateId: match.id }
        const nextDoc = {
          ...loadedDoc,
          sourceBoxes: normalizeSourceBoxes(loadedDoc.sourceBoxes),
        }
        latest.current = nextDoc
        setDoc(nextDoc)
        serverAt.current = loaded.updatedAt ?? 0
        ready.current = true
      } catch (e) {
        if (live) setError(e instanceof Error ? e.message : 'Could not open the report.')
      }
    })()
    return () => {
      live = false
    }
  }, [reportId])

  // Save two seconds after the last change, but only onto the copy this page
  // loaded. A newer copy on the server stops the save and asks which to keep.
  useEffect(() => {
    if (!doc || !ready.current || !dirty.current || conflict) return
    if (timer.current) window.clearTimeout(timer.current)
    setSaving(true)
    timer.current = window.setTimeout(async () => {
      await saveDocument(serverAt.current, doc)
      setSaving(false)
    }, 1500)
    return () => {
      if (timer.current) window.clearTimeout(timer.current)
    }
  }, [doc, reportId, conflict])

  async function saveDocument(base: number, next: ReportDocument): Promise<boolean> {
    try {
      const result = await request<{ savedAt: number; updatedAt: number }>(
        `/api/reports/${reportId}`,
        jsonPatch({ document: next, name: next.title, baseUpdatedAt: base }),
      )
      serverAt.current = result.updatedAt ?? result.savedAt
      setSavedAt(result.savedAt)
      setSaveError('')
      return true
    } catch (e) {
      const other = e instanceof ApiError && e.status === 409 ? (e.body as { report?: Report }).report : null
      if (other) {
        showConflict(other)
        setSaveError('')
        return false
      }
      setSaveError(e instanceof Error ? e.message : 'The report did not save. Try again.')
      return false
    }
  }

  /** Open or close the warning. The preview always closes with it. */
  function showConflict(next: Report | null) {
    setConflict(next)
    setShowOther(false)
  }

  function keepMine() {
    if (!conflict) return
    setSaving(true)
    void saveDocument(conflict.updatedAt ?? 0, doc!).then((ok) => {
      setSaving(false)
      if (!ok) return
      dirty.current = false
      showConflict(null)
      setStatus('Your words are saved over the other copy.')
    })
  }

  function useOtherCopy() {
    if (!conflict) return
    if (!conflict.document) {
      setStatus('The other copy has no writing fields.')
      return
    }
    // The local words go on the undo stack, so Take back can return them.
    pushUndo(doc!)
    typeBurst.current = { key: '', at: 0 }
    dirty.current = false
    const nextDoc = {
      ...conflict.document,
      sourceBoxes: normalizeSourceBoxes(conflict.document.sourceBoxes),
    }
    latest.current = nextDoc
    setDoc(nextDoc)
    serverAt.current = conflict.updatedAt ?? 0
    setSavedAt(conflict.updatedAt ?? null)
    showConflict(null)
    setStatus('The other copy is open. Take back brings your words back.')
  }

  // A phone shows one column, so the warning can appear above the field the
  // student is typing in. Bring it into view when a conflict starts.
  useEffect(() => {
    if (conflict) window.scrollTo({ top: 0 })
  }, [conflict])

  // Drag a free-positioned source box anywhere on the page.
  useEffect(() => {
    if (!dragSource) return
    const move = (event: PointerEvent) => {
      if (event.pointerType === 'mouse' && event.buttons === 0) {
        setDragSource(null)
        return
      }
      const dx = ((event.clientX - dragSource.startX) / dragSource.paperWidth) * 100
      const dy = ((event.clientY - dragSource.startY) / dragSource.paperWidth) * 100
      const maxX = Math.max(0, 100 - dragSource.w)
      const maxY = Math.max(0, dragSource.paperHeightPct - dragSource.boxHeightPct)
      const x = Math.round(Math.min(Math.max(0, dragSource.x + dx), maxX) * 10) / 10
      const y = Math.round(Math.min(Math.max(0, dragSource.y + dy), maxY) * 10) / 10
      const box = (current().sourceBoxes ?? []).find((entry) => entry.id === dragSource.id)
      if (!box || (box.x === x && box.y === y)) return
      if (!dragPushed.current) {
        dragPushed.current = true
        pushUndo(dragSource.before)
      }
      setSourcePosition(dragSource.id, x, y)
    }
    const up = () => setDragSource(null)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
    }
  }, [dragSource])

  // Warn before a change would lose unsaved text.
  useEffect(() => {
    const listener = (event: BeforeUnloadEvent) => {
      if (saving || conflict) event.preventDefault()
    }
    window.addEventListener('beforeunload', listener)
    return () => window.removeEventListener('beforeunload', listener)
  }, [saving, conflict])

  if (error && (!doc || !template))
    return (
      <main className="builder">
        <p role="alert" className="error">
          {error}
        </p>
        <a className="button" href="/?view=search">
          Back to the workspace
        </a>
      </main>
    )
  if (!doc || !template || !report)
    return <main className="builder">Loading the report…</main>

  const fieldById = (id: string) => template.fields.find((field) => field.id === id)
  const wordsNow = documentWords(doc, template)
  const target = totalTarget(template)
  const started = startedFields(doc, template)
  const cited = citedBlocks(report, doc)
  const sourceBoxes = normalizeSourceBoxes(doc.sourceBoxes)
  const sourceBottom = sourceBoxBottom(sourceBoxes)

  function pushUndo(current: ReportDocument) {
    setUndoStack((stack) => {
      const step = clone(current)
      const top = stack[stack.length - 1]
      // A step that changes nothing would cost the student an extra click.
      if (top && JSON.stringify(top) === JSON.stringify(step)) return stack
      return [...stack.slice(-19), step]
    })
  }

  /**
   * Set the report and add at most one undo step.
   * Typing in one box joins a burst: a pause of 800 ms starts the next step.
   * No box, or another box, starts a step at once.
   */
  function edit(next: ReportDocument, typingIn?: string) {
    // A second copy of the same change (a double event, a box that did not move)
    // must not leave a step that Take back cannot see.
    if (JSON.stringify(next) === JSON.stringify(latest.current ?? doc)) return
    const now = Date.now()
    const burst = typeBurst.current
    const sameBurst = typingIn !== undefined && burst.key === typingIn && now - burst.at <= 800
    if (!sameBurst) pushUndo(doc!)
    typeBurst.current = typingIn !== undefined ? { key: typingIn, at: now } : { key: '', at: 0 }
    dirty.current = true
    latest.current = next
    setDoc(next)
  }

  function takeBack() {
    const last = undoStack[undoStack.length - 1]
    if (!last) {
      setStatus('Nothing to take back.')
      return
    }
    setUndoStack((stack) => stack.slice(0, -1))
    typeBurst.current = { key: '', at: 0 }
    dirty.current = true
    latest.current = last
    setDoc(last)
  }

  /** Remember where the caret sits in a box, so Cite can use it later. */
  function markCaret(
    kind: 'cell' | 'caption',
    field: string,
    node: HTMLInputElement | HTMLTextAreaElement,
    where: { row?: number; column?: number; index?: number } = {},
  ) {
    caret.current = {
      kind,
      field,
      start: node.selectionStart ?? node.value.length,
      end: node.selectionEnd ?? node.value.length,
      ...where,
    }
  }

  /** Put the caret back after a re-render, so typing goes on where it was. */
  function placeCaretLater(
    node: () => HTMLInputElement | HTMLTextAreaElement | null,
    at: number,
    remember?: () => void,
  ) {
    window.setTimeout(() => {
      const target = node()
      target?.focus()
      target?.setSelectionRange(at, at)
      // Focus can reset the remembered spot, so set it after the focus.
      remember?.()
    }, 0)
  }

  function cite(block: Block, kind: 'cite' | 'quote' | 'heading' | 'snippet') {
    const field = fieldById(active)
    if (!field) {
      setStatus('Which field? Tap a field first.')
      return
    }
    const base = clone(doc!)
    const number = citationOf(base, block.id)
    let snippet = ''
    let sending = ''
    if (kind === 'cite') {
      snippet = `[${number}]`
      sending = `[${number}] sent to ${field.label}.`
    } else if (kind === 'quote') {
      snippet = quoteFor(block.items[0]?.snippet, block.heading, number)
      sending = `Quote sent to ${field.label}.`
    } else if (kind === 'heading') {
      const heading = block.heading.replace(/\s+/g, ' ').trim()
      if (!heading) {
        setStatus('This source has no heading.')
        return
      }
      snippet = `${heading} [${number}]`
      sending = `Heading sent to ${field.label} with [${number}].`
    } else {
      const text = (block.items[0]?.snippet ?? '').replace(/\s+/g, ' ').trim()
      if (!text) {
        setStatus('This source has no snippet.')
        return
      }
      snippet = `${text} [${number}]`
      sending = `Snippet sent to ${field.label} with [${number}].`
    }
    const spot = caret.current && caret.current.field === field.id ? caret.current : null

    // A caption with a caret takes the words, whatever the field type is.
    if (spot?.kind === 'caption') {
      const caption = { index: spot.index ?? 0, start: spot.start, end: spot.end }
      const images = base.images[field.id] ?? []
      const image = images[caption.index]
      if (!image) {
        setStatus('Tap a caption first.')
        return
      }
      const text = image.caption ?? ''
      const start = Math.min(caption.start, text.length)
      const end = Math.min(caption.end, text.length)
      images[caption.index] = {
        ...image,
        caption: `${text.slice(0, start)}${snippet}${text.slice(end)}`,
      }
      base.images[field.id] = images
      edit(base)
      placeCaretLater(
        () => captionRefs.current[`${field.id}-${caption.index}`] ?? null,
        start + snippet.length,
        () => {
          caret.current = {
            kind: 'caption',
            field: field.id,
            start: start + snippet.length,
            end: start + snippet.length,
            index: caption.index,
          }
        },
      )
      setStatus(sending)
      setPane('write')
      return
    }

    // A table cell takes the words too, at its own caret.
    if (field.type === 'table') {
      if (spot?.kind !== 'cell') {
        setStatus('Tap a table cell first.')
        return
      }
      const rowIndex = spot.row ?? 0
      const columnIndex = spot.column ?? 0
      const rows = base.tables[field.id] ?? []
      while (rows.length <= rowIndex)
        rows.push((field.columns ?? ['Column 1']).map(() => ''))
      const row = rows[rowIndex]!
      while (row.length <= columnIndex) row.push('')
      const cell = row[columnIndex] ?? ''
      const start = Math.min(spot.start, cell.length)
      const end = Math.min(spot.end, cell.length)
      row[columnIndex] = `${cell.slice(0, start)}${snippet}${cell.slice(end)}`
      base.tables[field.id] = rows
      edit(base)
      placeCaretLater(
        () => cellRefs.current[`${field.id}-${rowIndex}-${columnIndex}`] ?? null,
        start + snippet.length,
        () => {
          caret.current = {
            kind: 'cell',
            field: field.id,
            start: start + snippet.length,
            end: start + snippet.length,
            row: rowIndex,
            column: columnIndex,
          }
        },
      )
      setStatus(sending)
      setPane('write')
      return
    }

    if (field.type === 'image') {
      setStatus('Tap a caption first.')
      return
    }

    const editor = refs.current[field.id]
    if (!(editor instanceof HTMLDivElement)) {
      setStatus('Tap a text box first.')
      return
    }
    const range = insertRichText(editor, fieldRanges.current[field.id] ?? null, snippet)
    base.values[field.id] = serializeRich(editor)
    edit(base)
    fieldRanges.current[field.id] = range
    caret.current = { kind: 'value', field: field.id, start: 0, end: 0 }
    setStatus(sending)
    setPane('write')
  }

  function sendPhoto(block: Block) {
    if (!block.image) {
      setStatus('This source has no photo.')
      return
    }
    const field = fieldById(active)
    if (!field) {
      setStatus('Which field? Tap a field first.')
      return
    }
    const base = clone(doc!)
    base.images[field.id] = [
      ...(base.images[field.id] ?? []),
      { imageId: block.image.id, blockId: block.id, caption: '' },
    ]
    citationOf(base, block.id)
    edit(base)
    setStatus(`Photo added under ${field.label}. Type its caption.`)
    setPane('write')
  }

  /** Add a colored source box to the page. It is not student text. */
  function sendSourceBox(block: Block) {
    const field = fieldById(active)
    if (!field) {
      setStatus('Which field? Tap a field first.')
      return
    }
    const text = (block.items[0]?.snippet ?? '').replace(/\s+/g, ' ').trim().slice(0, 1200)
    const title = block.heading.replace(/\s+/g, ' ').trim()
    if (!title && !text && !block.image) {
      setStatus('This source has nothing to send.')
      return
    }
    const base = clone(doc!)
    const number = citationOf(base, block.id)
    const id =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `source-${Date.now()}-${Math.random().toString(36).slice(2)}`
    const existing = base.sourceBoxes ?? []
    const width = 44
    const near = existing.filter((entry) => entry.fieldId === field.id).length
    const paper = document.querySelector<HTMLElement>('.builder-paper')
    const fieldEl = document.querySelector<HTMLElement>(`[data-field="${field.id}"]`)
    const paperRect = paper?.getBoundingClientRect()
    const fieldRect = fieldEl?.getBoundingClientRect()
    let x = 52 + (existing.length % 3) * 3
    let y = 18 + (existing.length % 4) * 6
    if (paperRect && paperRect.width > 0 && fieldRect) {
      const paperHeightPct = (paperRect.height / paperRect.width) * 100
      y =
        ((fieldRect.top - paperRect.top) / paperRect.width) * 100 +
        2 +
        (near % 4) * 8
      y = Math.min(Math.max(2, y), Math.max(2, paperHeightPct - 70))
    }
    x = Math.min(Math.max(2, x), 100 - width - 2)
    const box: SourceBox = {
      id,
      blockId: block.id,
      fieldId: field.id,
      kind: block.image ? 'photo' : 'text',
      title: title.slice(0, 300),
      text,
      imageId: block.image?.id,
      sourceName: block.sourceName.slice(0, 200),
      url: block.url.slice(0, 1000),
      number,
      x: Math.round(x * 10) / 10,
      y: Math.round(y * 10) / 10,
      w: width,
    }
    base.sourceBoxes = [...existing, box]
    edit(base)
    setStatus(`Source [${number}] added to the page. Drag it anywhere.`)
    setPane('write')
  }

  /** Move a box during a drag without adding an undo step for every move. */
  function setSourcePosition(id: string, x: number, y: number) {
    const base = clone(current())
    const box = (base.sourceBoxes ?? []).find((entry) => entry.id === id)
    if (!box || (box.x === x && box.y === y)) return
    box.x = x
    box.y = y
    latest.current = base
    dirty.current = true
    setDoc(base)
  }

  function startSourceDrag(event: ReactPointerEvent<HTMLDivElement>, box: SourceBox) {
    if (event.button !== 0) return
    const target = event.target as HTMLElement | null
    if (target?.closest('button, a')) return
    const paper = document.querySelector<HTMLElement>('.builder-paper')
    if (!paper) return
    const paperRect = paper.getBoundingClientRect()
    const cardRect = event.currentTarget.getBoundingClientRect()
    if (!paperRect.width) return
    event.preventDefault()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    dragPushed.current = false
    setDragSource({
      id: box.id,
      startX: event.clientX,
      startY: event.clientY,
      x: box.x,
      y: box.y,
      w: box.w,
      paperWidth: paperRect.width,
      paperHeightPct: (paperRect.height / paperRect.width) * 100,
      boxHeightPct: (cardRect.height / paperRect.width) * 100,
      before: current(),
    })
  }

  function removeSourceBox(id: string) {
    const base = clone(current())
    base.sourceBoxes = (base.sourceBoxes ?? []).filter((box) => box.id !== id)
    edit(base)
  }

  const blockSource = (blockId: string): string => {
    const block = report.blocks.find((entry) => entry.id === blockId)
    return block ? block.sourceName || block.heading : ''
  }

  const current = () => latest.current ?? doc!

  const columnsFor = (field: TemplateField): string[] =>
    doc?.tableColumns?.[field.id] ?? field.columns ?? ['Column 1']

  function setCell(field: TemplateField, row: number, column: number, value: string) {
    const base = clone(current())
    const rows = base.tables[field.id] ?? []
    while (rows.length <= row) rows.push(columnsFor(field).map(() => ''))
    while (rows[row]!.length < columnsFor(field).length) rows[row]!.push('')
    rows[row]![column] = value
    base.tables[field.id] = rows
    edit(base, `table-${field.id}-${row}-${column}`)
  }

  function addRow(field: TemplateField) {
    const base = clone(current())
    const rows = base.tables[field.id] ?? []
    base.tables[field.id] = [...rows, columnsFor(field).map(() => '')]
    edit(base)
  }

  function removeRow(field: TemplateField) {
    const base = clone(current())
    const rows = base.tables[field.id] ?? []
    base.tables[field.id] = rows.slice(0, -1)
    edit(base)
  }

  function addColumn(field: TemplateField) {
    const base = clone(current())
    const columns = columnsFor(field)
    if (columns.length >= 8) return
    const next = [...columns, `Column ${columns.length + 1}`]
    base.tableColumns = { ...base.tableColumns, [field.id]: next }
    base.tables[field.id] = (base.tables[field.id] ?? []).map((row) => [...row, ''])
    edit(base)
  }

  function removeColumn(field: TemplateField) {
    const base = clone(current())
    const columns = columnsFor(field)
    if (columns.length <= 1) return
    base.tableColumns = { ...base.tableColumns, [field.id]: columns.slice(0, -1) }
    base.tables[field.id] = (base.tables[field.id] ?? []).map((row) => row.slice(0, -1))
    edit(base)
  }

  function setCaption(fieldId: string, index: number, caption: string) {
    const base = clone(doc!)
    const list = base.images[fieldId] ?? []
    if (!list[index]) return
    list[index] = { ...list[index]!, caption }
    base.images[fieldId] = list
    edit(base, `caption-${fieldId}-${index}`)
  }

  function removePhoto(fieldId: string, index: number) {
    const base = clone(doc!)
    base.images[fieldId] = (base.images[fieldId] ?? []).filter((_, at) => at !== index)
    edit(base)
  }

  async function copyMarkdown() {
    try {
      await navigator.clipboard.writeText(documentMarkdown(doc!, template!, report!.blocks))
      setStatus('Copied the report as text.')
    } catch {
      setStatus('Could not copy. Use print instead.')
    }
  }

  async function makeShare() {
    try {
      const result = await request<{ path: string }>(
        `/api/reports/${reportId}/share`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
      )
      const link = `${window.location.origin}${result.path}`
      setShare(link)
      try {
        await navigator.clipboard.writeText(link)
        setStatus('A read-only link is copied. Send it to your teacher.')
      } catch {
        setStatus('A read-only link is ready below.')
      }
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Could not make a link.')
    }
  }

  async function loadVersions() {
    try {
      const result = await request<{ versions: Version[] }>(`/api/reports/${reportId}/versions`)
      setVersions(result.versions)
      setStatus(result.versions.length ? 'Pick a version to go back to.' : 'No saved copies yet.')
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Could not load the copies.')
    }
  }

  async function restore(versionId: string) {
    try {
      const result = await request<{ report: Report }>(
        `/api/reports/${reportId}/versions/${versionId}/restore`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' },
      )
      if (result.report.document) {
        pushUndo(doc!)
        dirty.current = true
        const nextDoc = {
          ...result.report.document,
          sourceBoxes: normalizeSourceBoxes(result.report.document.sourceBoxes),
        }
        latest.current = nextDoc
        setDoc(nextDoc)
      }
      setStatus('Old copy restored.')
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Could not restore that copy.')
    }
  }

  // The searches this report was made from. A guide keeps one section per
  // search; a single-search report has one group with no section name.
  const searchGroups = (() => {
    const groups: { key: string; label: string; blocks: Block[] }[] = []
    const byKey = new Map<string, { key: string; label: string; blocks: Block[] }>()
    const reportSearch = searches.find((entry) => entry.id === report.searchId)
    const fallback =
      reportSearch?.name || report.fields.text.trim() || report.name || 'This report'
    for (const block of report.blocks) {
      const section = (block.section ?? '').trim()
      const key = section || '__report__'
      let group = byKey.get(key)
      if (!group) {
        group = { key, label: section || fallback, blocks: [] }
        byKey.set(key, group)
        groups.push(group)
      }
      group.blocks.push(block)
    }
    return groups
  })()
  const currentSearchKey = searchGroups.some((group) => group.key === pickSearch)
    ? pickSearch
    : (searchGroups[0]?.key ?? '')
  const currentSearch = searchGroups.find((group) => group.key === currentSearchKey)
  const pickerBlocks = currentSearch
    ? [...currentSearch.blocks].sort(
        (a, b) => b.stars - a.stars || b.updatedAt - a.updatedAt,
      )
    : []
  const activeField = fieldById(active)
  const editableText =
    activeField && activeField.type !== 'table' && activeField.type !== 'image' ? activeField : null
  const imageEntries = template.fields.flatMap((field) =>
    (doc.images[field.id] ?? []).map((image, index) => ({
      fieldId: field.id,
      fieldLabel: field.label,
      index,
      image,
    })),
  )
  const selectedEntry = selectedImage
    ? imageEntries.find(
        (entry) => entry.fieldId === selectedImage.fieldId && entry.index === selectedImage.index,
      )
    : undefined
  const editingImage =
    selectedEntry ??
    (activeField ? imageEntries.find((entry) => entry.fieldId === activeField.id) : undefined) ??
    imageEntries[0] ??
    null
  const textAlign = activeField ? (doc.fieldAlign?.[activeField.id] ?? 'left') : 'left'

  function richRoot(field: TemplateField): HTMLDivElement | null {
    return refs.current[field.id] ?? null
  }

  function saveRichValue(field: TemplateField, next: string, range: Range) {
    const base = clone(current())
    if ((base.values[field.id] ?? '') !== next) {
      base.values[field.id] = next
      edit(base, `value-${field.id}`)
    }
    fieldRanges.current[field.id] = range
  }

  /** Wrap or unwrap selected words with bold, italic or underline. */
  function toggleInline(label: string, tag: InlineStyleTag, placeholder: string) {
    if (!editableText) {
      setStatus('Click a text field first.')
      return
    }
    const field = editableText
    const root = richRoot(field)
    if (!root) {
      setStatus('Click a text field first.')
      return
    }
    const result = toggleInlineRich(
      root,
      fieldRanges.current[field.id] ?? null,
      tag,
      placeholder,
    )
    saveRichValue(field, serializeRich(root), result.range)
    if (result.status === 'added') setStatus(`${label} added. Type your words.`)
    else if (result.status === 'removed') setStatus(`${label} removed.`)
    else setStatus(`${label} applied to ${field.label}.`)
  }

  /** Add or remove a heading, bullet or number style on the chosen lines. */
  function toggleBlock(kind: RichBlockKind, label: string) {
    if (!editableText) {
      setStatus('Click a text field first.')
      return
    }
    const field = editableText
    const root = richRoot(field)
    if (!root) {
      setStatus('Click a text field first.')
      return
    }
    const result = toggleBlockRich(root, fieldRanges.current[field.id] ?? null, kind)
    saveRichValue(field, serializeRich(root), result.range)
    setStatus(`${label} ${result.status === 'removed' ? 'removed' : 'applied'} in ${field.label}.`)
  }

  function setFieldAlign(align: 'left' | 'center' | 'right') {
    if (!editableText) {
      setStatus('Click a text field first.')
      return
    }
    const base = clone(current())
    const next = { ...(base.fieldAlign ?? {}) }
    if (align === 'left') delete next[editableText.id]
    else next[editableText.id] = align
    if (Object.keys(next).length) base.fieldAlign = next
    else delete base.fieldAlign
    edit(base)
  }

  function updateImage(update: Partial<Pick<DocumentImage, 'width' | 'align' | 'crop'>>) {
    if (!editingImage) return
    const base = clone(current())
    const list = base.images[editingImage.fieldId] ?? []
    const image = list[editingImage.index]
    if (!image) return
    list[editingImage.index] = { ...image, ...update }
    base.images[editingImage.fieldId] = list
    edit(base)
  }

  function replaceFigureImage(blockId: string) {
    if (!editingImage) return
    const block = report?.blocks.find((entry) => entry.id === blockId)
    if (!block?.image) return
    const base = clone(current())
    const list = base.images[editingImage.fieldId] ?? []
    const image = list[editingImage.index]
    if (!image) return
    list[editingImage.index] = { ...image, imageId: block.image.id, blockId: block.id }
    base.images[editingImage.fieldId] = list
    citationOf(base, block.id)
    edit(base)
    setStatus('Photo replaced.')
  }

  function removeEditingPhoto() {
    if (!editingImage) return
    removePhoto(editingImage.fieldId, editingImage.index)
    setSelectedImage(null)
  }

  /** Add student notes to the end of a text field. */
  function addTextToField(field: TemplateField, raw: string, from: string): boolean {
    const clean = raw.replace(/\r\n?/g, '\n').trim()
    if (!clean) {
      setStatus('No text was found.')
      return false
    }
    const base = clone(current())
    const before = base.values[field.id] ?? ''
    const sep = before.trim() ? '\n\n' : ''
    const room = MAX_FIELD_CHARS - before.length - sep.length
    if (room <= 0) {
      setStatus(`${field.label} is full.`)
      return false
    }
    const added = clean.slice(0, room)
    base.values[field.id] = before.trim()
      ? `${before.replace(/\s+$/, '')}${sep}${added}`
      : added
    edit(base)
    const words = countWords(added)
    const cut = clean.length > added.length ? ' The end did not fit.' : ''
    setStatus(
      `Added ${words} ${words === 1 ? 'word' : 'words'} to ${field.label} from ${from}.${cut}`,
    )
    return true
  }

  async function importTextFile(file: File | undefined) {
    if (!file) return
    if (!editableText) {
      setStatus('Click a text field on the page first.')
      if (docImportRef.current) docImportRef.current.value = ''
      return
    }
    const field = editableText
    setToolsBusy('text')
    setStatus(`Reading ${file.name}…`)
    try {
      const text = await readDocument(file)
      addTextToField(field, text, file.name)
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Could not read that document.')
    } finally {
      setToolsBusy('')
      if (docImportRef.current) docImportRef.current.value = ''
    }
  }

  function addPastedText() {
    if (!editableText) {
      setStatus('Click a text field on the page first.')
      return
    }
    if (addTextToField(editableText, pasteNotes, 'pasted notes')) setPasteNotes('')
  }

  async function importPhotoFile(file: File | undefined) {
    if (!file) return
    const mode = photoImportMode.current
    const fieldId = activeField?.id ?? ''
    const fieldLabel = activeField?.label ?? ''
    const targetFieldId = editingImage?.fieldId ?? ''
    const targetImageId = editingImage?.image.imageId ?? ''
    if (mode === 'add' && !fieldId) {
      setStatus('Click a field on the page first.')
      if (photoImportRef.current) photoImportRef.current.value = ''
      return
    }
    if (mode === 'replace' && (!targetFieldId || !targetImageId)) {
      setStatus('Click a photo on the page first.')
      if (photoImportRef.current) photoImportRef.current.value = ''
      return
    }
    setToolsBusy('photo')
    setStatus('Saving the photo from your device…')
    try {
      const picked = await readImage(file)
      const result = await request<{ imageId: string }>(
        '/api/report-images',
        jsonPost({ reportId, data: picked.data, type: picked.type, name: picked.name }),
      )
      const base = clone(current())
      if (mode === 'replace') {
        const list = base.images[targetFieldId] ?? []
        const at = list.findIndex((image) => image.imageId === targetImageId)
        if (at < 0) {
          setStatus('That photo changed before the upload finished. Try again.')
        } else {
          list[at] = { ...list[at]!, imageId: result.imageId, blockId: DEVICE_BLOCK_ID }
          base.images[targetFieldId] = list
          edit(base)
          setSelectedImage({ fieldId: targetFieldId, index: at })
          setStatus('Photo replaced from your device.')
        }
      } else if (fieldId) {
        const list = base.images[fieldId] ?? []
        const nextIndex = list.length
        list.push({ imageId: result.imageId, blockId: DEVICE_BLOCK_ID, caption: '' })
        base.images[fieldId] = list
        edit(base)
        setActive(fieldId)
        setSelectedImage({ fieldId, index: nextIndex })
        setStatus(`Photo added under ${fieldLabel}. Type its caption.`)
      }
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Could not save that photo.')
    } finally {
      setToolsBusy('')
      if (photoImportRef.current) photoImportRef.current.value = ''
    }
  }

  function chooseField(id: string) {
    setActive(id)
    document
      .querySelector<HTMLElement>(`[data-field="${id}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }

  const notDone = template.fields.filter((field) => {
    const note = fieldNote(doc, template, field.id)
    return note.startsWith('Not written') || note.startsWith('No rows') || note.startsWith('No photo')
  })
  const checklist = allChecklist(template)
  const checks = handInChecks(report, doc, template)
  const sourceBoxCount = (doc.sourceBoxes ?? []).length

  // Only the fields that differ: those are the words one choice or the other would lose.
  const diffs = conflict?.document
    ? fieldDiffs(doc, conflict.document, template).filter((entry) => entry.status !== 'same')
    : []
  const nameDiffers = Boolean(conflict && (conflict.document?.title ?? '') !== doc.title)
  const hasDiff = nameDiffers || diffs.length > 0

  function goToField(entry: HandInCheck) {
    setActive(entry.fieldId)
    const section = document.querySelector<HTMLElement>(`[data-field="${entry.fieldId}"]`)
    if (!section) return
    section.scrollIntoView({ block: 'center' })
    const node =
      entry.captionIndex !== undefined
        ? section.querySelectorAll<HTMLElement>('.caption-input')[entry.captionIndex]
        : section.querySelector<HTMLElement>('textarea, input, [contenteditable="true"]')
    node?.focus({ preventScroll: true })
    // A phone has no room for the panel and the field at the same time.
    if (window.matchMedia('(max-width: 960px)').matches) setCheckOpen(false)
  }

  return (
    <main className={`builder pane-${pane}`}>
      <div className="builder-top no-print">
        <a href="/?view=search">← Workspace</a>
        <input
          className="builder-name"
          value={doc.title}
          maxLength={160}
          aria-label="Report name"
          placeholder="Name your report"
          onChange={(event) => {
            const base = clone(doc)
            base.title = event.target.value
            edit(base, 'title')
          }}
        />
        <span className="chip">{template.name}</span>
        <span className="builder-progress">
          {started} of {template.fields.length} fields started · {wordsNow}
          {target ? ` / ${target}` : ''} words
        </span>
        <span className="builder-saved" aria-live="polite">
          {saving ? 'Saving…' : conflict || saveError ? 'Not saved' : savedAt ? `Saved ${clock(savedAt)}` : ''}
        </span>
        <div className="builder-actions">
          <button type="button" className="secondary" onClick={takeBack} disabled={!undoStack.length}>
            Take back
          </button>
          <button
            type="button"
            className="secondary"
            aria-expanded={more}
            aria-controls="builder-more"
            onClick={() => setMore(!more)}
          >
            More
          </button>
          <button
            type="button"
            className="secondary"
            aria-expanded={checkOpen}
            aria-label="Check before you hand in"
            onClick={() => setCheckOpen(!checkOpen)}
          >
            Check{checks.length ? ` (${checks.length})` : ''}
          </button>
          <button type="button" onClick={() => window.print()}>
            Print<span className="only-wide"> / Save as PDF</span>
          </button>
        </div>
      </div>

      {saveError && (
        <p role="alert" className="error no-print">
          {saveError}
        </p>
      )}
      {conflict && (
        <div className="builder-conflict no-print" role="alert">
          <h2>This report changed somewhere else</h2>
          <p>
            Another tab or device saved newer words
            {conflict.updatedAt ? ` at ${clock(conflict.updatedAt)}` : ''}. Your words are still
            on this page. Pick the copy to keep.
          </p>
          <div className="builder-conflict-actions">
            <button type="button" onClick={keepMine}>
              Keep my words
            </button>
            <button type="button" className="secondary" onClick={useOtherCopy}>
              Use the other copy
            </button>
            <button
              type="button"
              className="link tiny"
              aria-expanded={showOther}
              aria-controls="conflict-preview"
              onClick={() => setShowOther(!showOther)}
            >
              {showOther ? 'Hide the other copy' : 'Read the other copy'}
            </button>
            <button type="button" className="link tiny" onClick={() => void copyMarkdown()}>
              Copy my words first
            </button>
          </div>
          {showOther && (
            <div className="conflict-preview" id="conflict-preview">
              <p className="conflict-preview-title">
                The other copy. Fields marked below are not the same in the two copies. Nothing
                changes until you pick a copy.
              </p>
              {hasDiff ? (
                <ul>
                  {nameDiffers && (
                    <li>
                      <strong>Report name</strong>
                      <span className="conflict-tag">Differs</span>
                      <p>The other copy: {conflict.document?.title || 'no name'}</p>
                    </li>
                  )}
                  {diffs.map((entry) => (
                    <li key={entry.fieldId}>
                      <strong>{entry.label}</strong>
                      <span className="conflict-tag">{diffLabels[entry.status]}</span>
                      <p>
                        {entry.other
                          ? `The other copy: ${entry.other}`
                          : 'Nothing in the other copy.'}
                      </p>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>No field text differs. Only the time of the save changed.</p>
              )}
            </div>
          )}
        </div>
      )}
      {status && (
        <p className="notice no-print" role="status">
          {status}
          <button type="button" className="link tiny" onClick={() => setStatus('')}>
            Close
          </button>
        </p>
      )}

      {checkOpen && (
        <section className="builder-check no-print" aria-label="Check before you hand in">
          <div className="builder-check-head">
            <h2>Check before you hand in</h2>
            <button type="button" className="link tiny" onClick={() => setCheckOpen(false)}>
              Close
            </button>
          </div>
          <p className="builder-check-words">
            {wordsNow} of {target} words in the report
            {target ? ` (${Math.round((wordsNow / target) * 100)}%)` : ''}.
          </p>
          {sourceBoxCount > 0 && (
            <p className="hint">
              {sourceBoxCount} source {sourceBoxCount === 1 ? 'box' : 'boxes'} print with a
              Source label. Remove any you no longer need.
            </p>
          )}
          {checks.length > 0 ? (
            <ul className="check-lines">
              {checks.map((entry) => (
                <li key={entry.id}>
                  <button type="button" className="link check-line" onClick={() => goToField(entry)}>
                    {entry.message} <span aria-hidden="true">Go →</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="hint">Nothing to fix. Read the page once more, then print.</p>
          )}
        </section>
      )}

      {more && (
        <div className="builder-more no-print" id="builder-more">
          <button type="button" className="secondary" onClick={() => void copyMarkdown()}>
            Copy as text
          </button>
          <button type="button" className="secondary" onClick={() => void makeShare()}>
            Read-only link
          </button>
          <button type="button" className="secondary" onClick={() => void loadVersions()}>
            Old copies
          </button>
          <a className="button secondary" href="/templates">
            My templates
          </a>
          <label className="inline toggle">
            <input
              type="checkbox"
              checked={doc.showEmpty === true}
              onChange={(event) => {
                const base = clone(doc)
                base.showEmpty = event.target.checked
                edit(base)
              }}
            />
            <span>Show empty fields in the printout</span>
          </label>
          {share && (
            <p className="hint">
              <a href={share} target="_blank" rel="noreferrer noopener">
                {share}
              </a>
            </p>
          )}
          {versions.length > 0 && (
            <ul className="check-list">
              {versions.map((version) => (
                <li key={version.id}>
                  <span>{new Date(version.createdAt).toLocaleString()}</span>
                  <button type="button" className="link" onClick={() => void restore(version.id)}>
                    Restore
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="builder-body">
        <div className="builder-research">
          <aside className="builder-tools no-print" aria-label="Editing tools">
            <button
              type="button"
              className="link no-print only-phone"
              onClick={() => setPane('write')}
            >
              ← Back to the report
            </button>
            <h2>Editing tools</h2>
            <input
              ref={docImportRef}
              type="file"
              hidden
              accept=".pdf,.docx,.txt,application/pdf,text/plain"
              onChange={(event) => void importTextFile(event.target.files?.[0])}
            />
            <input
              ref={photoImportRef}
              type="file"
              hidden
              accept="image/*"
              onChange={(event) => void importPhotoFile(event.target.files?.[0])}
            />
            <section className="tools-section" aria-label="Text tools">
              <h3>Text</h3>
              {editableText ? (
                <>
                  <p className="tools-target">Field: {editableText.label}</p>
                  <div className="tool-row" role="group" aria-label="Text style">
                    <button
                      type="button"
                      className="tool-btn tool-bold"
                      title="Bold selected words"
                      onClick={() => toggleInline('Bold', 'strong', 'bold')}
                    >
                      B
                    </button>
                    <button
                      type="button"
                      className="tool-btn tool-italic"
                      title="Italic selected words"
                      onClick={() => toggleInline('Italic', 'em', 'italic')}
                    >
                      I
                    </button>
                    <button
                      type="button"
                      className="tool-btn tool-underline"
                      title="Underline selected words"
                      onClick={() => toggleInline('Underline', 'u', 'underline')}
                    >
                      U
                    </button>
                  </div>
                  <div className="tool-row" role="group" aria-label="Paragraph style">
                    <button
                      type="button"
                      className="tool-btn"
                      onClick={() => toggleBlock('heading', 'Heading')}
                    >
                      Heading
                    </button>
                    <button
                      type="button"
                      className="tool-btn"
                      onClick={() => toggleBlock('bullet', 'Bullet list')}
                    >
                      Bullets
                    </button>
                    <button
                      type="button"
                      className="tool-btn"
                      onClick={() => toggleBlock('number', 'Numbered list')}
                    >
                      Numbered
                    </button>
                  </div>
                  <div className="tool-row" role="group" aria-label="Text alignment">
                    {(['left', 'center', 'right'] as const).map((align) => (
                      <button
                        key={align}
                        type="button"
                        className="tool-btn"
                        aria-pressed={textAlign === align}
                        onClick={() => setFieldAlign(align)}
                      >
                        {align === 'left' ? 'Left' : align === 'center' ? 'Center' : 'Right'}
                      </button>
                    ))}
                  </div>
                  <p className="hint">
                    Select words in a text box, then pick a tool. The style shows right in the box,
                    in print, and on the share page.
                  </p>
                  <div className="tools-import">
                    <p className="tools-target">Add notes from your device</p>
                    <div className="tool-row">
                      <button
                        type="button"
                        className="tool-btn"
                        disabled={toolsBusy === 'text'}
                        title="Use notes from a PDF, DOCX or TXT file on this device"
                        onClick={() => docImportRef.current?.click()}
                      >
                        Import document…
                      </button>
                    </div>
                    <textarea
                      className="paste-notes"
                      rows={3}
                      value={pasteNotes}
                      placeholder="Copy notes from a document and paste them here…"
                      aria-label="Notes to paste"
                      onChange={(event) => setPasteNotes(event.target.value)}
                    />
                    <div className="tool-row">
                      <button
                        type="button"
                        className="tool-btn"
                        disabled={!pasteNotes.trim() || toolsBusy === 'text'}
                        onClick={addPastedText}
                      >
                        Add pasted text
                      </button>
                    </div>
                    <p className="hint">
                      Text is added to the end of {editableText.label}. Files can be PDF, DOCX or
                      TXT, up to 10 MB. Up to 20,000 characters are added.
                    </p>
                  </div>
                </>
              ) : (
                <p className="hint">
                  Click a text field on the page to edit it. Table cells do not use these text
                  styles.
                </p>
              )}
            </section>
            <section className="tools-section" aria-label="Photo tools">
              <h3>Photos</h3>
              <div className="tool-row">
                <button
                  type="button"
                  className="tool-btn"
                  disabled={!activeField || toolsBusy === 'photo'}
                  title={
                    activeField
                      ? 'Add a new photo under the chosen field'
                      : 'Click a field on the page first'
                  }
                  onClick={() => {
                    photoImportMode.current = 'add'
                    photoImportRef.current?.click()
                  }}
                >
                  Add photo from device…
                </button>
              </div>
              {editingImage ? (
                <>
                  <p className="tools-target">
                    {editingImage.fieldLabel} · Figure {editingImage.index + 1}
                  </p>
                  <div className="tool-row" role="group" aria-label="Photo size">
                    {([
                      ['Small', 40],
                      ['Medium', 65],
                      ['Full', 100],
                    ] as const).map(([name, width]) => (
                      <button
                        key={name}
                        type="button"
                        className="tool-btn"
                        aria-pressed={
                          width === 100
                            ? (editingImage.image.width ?? 100) > 75
                            : width === 40
                              ? (editingImage.image.width ?? 100) <= 45
                              : (editingImage.image.width ?? 100) > 45 &&
                                (editingImage.image.width ?? 100) <= 75
                        }
                        onClick={() => updateImage({ width })}
                      >
                        {name}
                      </button>
                    ))}
                  </div>
                  <div className="tool-row" role="group" aria-label="Photo alignment">
                    {(['left', 'center', 'right'] as const).map((align) => (
                      <button
                        key={align}
                        type="button"
                        className="tool-btn"
                        aria-pressed={(editingImage.image.align ?? 'center') === align}
                        onClick={() => updateImage({ align })}
                      >
                        {align === 'left' ? 'Left' : align === 'center' ? 'Center' : 'Right'}
                      </button>
                    ))}
                  </div>
                  <div className="tool-row" role="group" aria-label="Photo crop">
                    {([
                      ['Original', 'original'],
                      ['Wide', 'wide'],
                      ['Square', 'square'],
                    ] as const).map(([name, crop]) => (
                      <button
                        key={crop}
                        type="button"
                        className="tool-btn"
                        aria-pressed={(editingImage.image.crop ?? 'original') === crop}
                        onClick={() => updateImage({ crop })}
                      >
                        {name}
                      </button>
                    ))}
                  </div>
                  <label className="field">
                    <span>Caption</span>
                    <textarea
                      rows={2}
                      value={editingImage.image.caption}
                      placeholder="Type the caption"
                      onChange={(event) =>
                        setCaption(editingImage.fieldId, editingImage.index, event.target.value)
                      }
                    />
                  </label>
                  <div className="tool-row">
                    <button
                      type="button"
                      className="link tiny"
                      disabled={toolsBusy === 'photo'}
                      onClick={() => {
                        photoImportMode.current = 'replace'
                        photoImportRef.current?.click()
                      }}
                    >
                      Replace with photo from device…
                    </button>
                  </div>
                  <label className="field">
                    <span>Replace with research photo</span>
                    <select
                      value=""
                      onChange={(event) => {
                        if (event.target.value) replaceFigureImage(event.target.value)
                      }}
                    >
                      <option value="">Pick another photo…</option>
                      {report.blocks
                        .filter(
                          (block) =>
                            block.image &&
                            !(
                              block.id === editingImage.image.blockId &&
                              block.image.id === editingImage.image.imageId
                            ),
                        )
                        .map((block) => (
                          <option key={block.id} value={block.id}>
                            {block.heading || block.sourceName || block.url}
                          </option>
                        ))}
                    </select>
                  </label>
                  <div className="tool-row">
                    <button
                      type="button"
                      className="link tiny"
                      onClick={removeEditingPhoto}
                    >
                      Remove photo
                    </button>
                  </div>
                  <p className="hint">Click a photo on the page to edit it.</p>
                </>
              ) : (
                <p className="hint">
                  Click a field, then add a photo from your device. Add photos from Search blocks
                  with Photo.
                </p>
              )}
            </section>
          </aside>

          <aside className="builder-picker no-print" aria-label="Search blocks">
            <h2>Search blocks</h2>
            <p className="hint">
              Pick a search, pick a field, then send a block. Send to report adds a colored source
              box to the page. Drag it anywhere. Heading and Snippet also add the source number.
            </p>
            {searchGroups.length > 0 ? (
              <>
                <label className="field">
                  <span>Search</span>
                  <select
                    value={currentSearchKey}
                    onChange={(event) => setPickSearch(event.target.value)}
                  >
                    {searchGroups.map((group) => (
                      <option key={group.key} value={group.key}>
                        {group.label} · {group.blocks.length}{' '}
                        {group.blocks.length === 1 ? 'block' : 'blocks'}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="field">
                  <span>Send to field</span>
                  <select
                    value={activeField ? activeField.id : ''}
                    onChange={(event) => chooseField(event.target.value)}
                  >
                    <option value="">Choose a field…</option>
                    {template.fields.map((field) => (
                      <option key={field.id} value={field.id}>
                        {field.label}
                      </option>
                    ))}
                  </select>
                </label>
                <ul className="source-list picker-list">
                  {pickerBlocks.map((block) => (
                    <li key={block.id} className="source-card">
                      <div className="source-head">
                        <a href={block.url} target="_blank" rel="noreferrer noopener">
                          {block.heading}
                        </a>
                        <span className="stars-line" aria-label={`${block.stars} of 5 stars`}>
                          {'★'.repeat(block.stars)}
                        </span>
                      </div>
                      <p className="source-name">{block.sourceName}</p>
                      {block.items[0]?.snippet && (
                        <p className="source-snippet">
                          {block.items[0].snippet.slice(0, 180)}
                        </p>
                      )}
                      {block.image && (
                        <img
                          className="source-thumb"
                          src={`/api/images/${block.image.id}`}
                          alt={block.image.alt || block.heading}
                          loading="lazy"
                        />
                      )}
                      <div className="source-actions picker-actions">
                        <button
                          type="button"
                          className="link tiny"
                          onClick={() => cite(block, 'cite')}
                        >
                          Cite
                        </button>
                        <button
                          type="button"
                          className="link tiny"
                          onClick={() => cite(block, 'quote')}
                          disabled={!block.items[0]?.snippet}
                        >
                          Quote
                        </button>
                        <button
                          type="button"
                          className="link tiny"
                          onClick={() => sendPhoto(block)}
                          disabled={!block.image}
                        >
                          Photo
                        </button>
                        <button
                          type="button"
                          className="link tiny"
                          title="Add the heading and its source number"
                          onClick={() => cite(block, 'heading')}
                          disabled={!block.heading.trim()}
                        >
                          Heading
                        </button>
                        <button
                          type="button"
                          className="link tiny"
                          title="Add the snippet and its source number"
                          onClick={() => cite(block, 'snippet')}
                          disabled={!block.items[0]?.snippet?.trim()}
                        >
                          Snippet
                        </button>
                        <button
                          type="button"
                          className="link tiny"
                          title="Add a colored source box under the chosen field"
                          onClick={() => sendSourceBox(block)}
                          disabled={!block.heading.trim() && !block.items[0]?.snippet && !block.image}
                        >
                          Send to report
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="hint">
                No blocks in this report yet. Go back to the search and rate some blocks.
              </p>
            )}
          </aside>
        </div>

        <section className="builder-write">
          <button type="button" className="link no-print only-phone" onClick={() => setPane('research')}>
            ← Research &amp; tools
          </button>
          <article className="paper paper-plain builder-paper" id="builder-page">
            <div
              className="paper-flow"
              style={{
                paddingLeft: `${template.marginMm}mm`,
                paddingRight: `${template.marginMm}mm`,
                paddingTop: `${template.marginMm}mm`,
                paddingBottom: `${template.marginMm}mm`,
                minHeight: sourceBottom ? `${sourceBottom}cqw` : undefined,
              }}
            >
              <PageParts
                template={template}
                title={doc.title || 'Untitled report'}
                header={[doc.header.name, doc.header.date, doc.header.course].filter(Boolean)}
                nameSlot={
                  <div className="paper-header">
                    {(['name', 'date', 'course'] as const).map((key) => (
                      <input
                        key={key}
                        className="paper-header-input"
                        value={doc.header[key]}
                        aria-label={key === 'name' ? 'Your name' : key === 'date' ? 'Date' : 'Course'}
                        placeholder={key === 'name' ? 'Your name' : key === 'date' ? 'Date' : 'Course'}
                        onChange={(event) => {
                          const base = clone(doc)
                          base.header = { ...base.header, [key]: event.target.value }
                          edit(base, `header-${key}`)
                        }}
                      />
                    ))}
                  </div>
                }
              />

              {notDone.length > 0 && (
                <p className="builder-todo no-print">
                  Not done yet: {notDone.map((field) => field.label).join(', ')}. Empty fields still
                  save.
                </p>
              )}

              {template.fields.map((field) => {
                const note = fieldNote(doc, template, field.id)
                const fieldWordCount = fieldWords(doc, template, field.id)
                // A figure cites its source too, without a number in the text.
                const numbers = [
                  ...new Set(fieldText(doc, field.id).match(/\[\d{1,3}\]/g) ?? []),
                ].map((token) => Number(token.slice(1, -1)))
                for (const image of doc.images[field.id] ?? []) {
                  const at = doc.citations.indexOf(image.blockId)
                  if (at >= 0) numbers.push(at + 1)
                }
                const fieldCited = [...new Set(numbers)]
                  .map(
                    (number) =>
                      cited.find((entry) => entry.number === number) ?? {
                        number,
                        block: report.blocks.find(
                          (block) => block.id === doc.citations[number - 1],
                        ),
                      },
                  )
                  .filter((entry): entry is { number: number; block: Block } => Boolean(entry.block))
                const images = doc.images[field.id] ?? []
                return (
                  <section
                    key={field.id}
                    data-field={field.id}
                    className={`paper-field editor-field ${active === field.id ? 'is-active' : ''} ${
                      note.startsWith('Not written') ? 'needs-text' : ''
                    }`}
                    onClick={() => setActive(field.id)}
                  >
                    <div className="field-head">
                      <h2>{field.label}</h2>
                      <span className="field-target no-print">
                        {field.words ? `${field.words} words` : ''}
                      </span>
                      <button
                        type="button"
                        className="link tiny no-print"
                        aria-expanded={Boolean(hints[field.id])}
                        onClick={(event) => {
                          event.stopPropagation()
                          setHints((now) => ({ ...now, [field.id]: !now[field.id] }))
                        }}
                      >
                        ?
                      </button>
                    </div>
                    {hints[field.id] && (
                      <div className="hint no-print">
                        <p>{field.hint}</p>
                        {field.evidence && field.evidence !== 'none' && (
                          <p>{evidenceText[field.evidence]}</p>
                        )}
                        {(field.checklist ?? []).map((item) => (
                          <p key={item}>☐ {item}</p>
                        ))}
                      </div>
                    )}
                    {field.type === 'table' ? (
                      <div className="field-table">
                        <table>
                          <thead>
                            <tr>
                              {columnsFor(field).map((column, index) => (
                                <th key={index}>{column}</th>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {(doc.tables[field.id] ?? []).map((row, rowIndex) => (
                              <tr key={rowIndex}>
                                {row.map((cell, columnIndex) => (
                                  <td key={columnIndex}>
                                    <input
                                      value={cell}
                                      ref={(node) => {
                                        cellRefs.current[`${field.id}-${rowIndex}-${columnIndex}`] = node
                                      }}
                                      aria-label={`${field.label} row ${rowIndex + 1} ${columnsFor(field)[columnIndex] ?? ''}`}
                                      onFocus={(event) => {
                                        setActive(field.id)
                                        markCaret('cell', field.id, event.currentTarget, {
                                          row: rowIndex,
                                          column: columnIndex,
                                        })
                                      }}
                                      onSelect={(event) =>
                                        markCaret('cell', field.id, event.currentTarget, {
                                          row: rowIndex,
                                          column: columnIndex,
                                        })
                                      }
                                      onKeyUp={(event) =>
                                        markCaret('cell', field.id, event.currentTarget, {
                                          row: rowIndex,
                                          column: columnIndex,
                                        })
                                      }
                                      onClick={(event) =>
                                        markCaret('cell', field.id, event.currentTarget, {
                                          row: rowIndex,
                                          column: columnIndex,
                                        })
                                      }
                                      onChange={(event) => {
                                        markCaret('cell', field.id, event.currentTarget, {
                                          row: rowIndex,
                                          column: columnIndex,
                                        })
                                        setCell(field, rowIndex, columnIndex, event.target.value)
                                      }}
                                    />
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        <div className="field-row-actions no-print">
                          <button type="button" className="link tiny" onClick={() => addRow(field)}>
                            Add row
                          </button>
                          {(doc.tables[field.id] ?? []).length > 1 && (
                            <button type="button" className="link tiny" onClick={() => removeRow(field)}>
                              Remove last row
                            </button>
                          )}
                          <button
                            type="button"
                            className="link tiny"
                            disabled={columnsFor(field).length >= 8}
                            onClick={() => addColumn(field)}
                          >
                            Add column
                          </button>
                          {columnsFor(field).length > 1 && (
                            <button
                              type="button"
                              className="link tiny"
                              onClick={() => removeColumn(field)}
                            >
                              Remove last column
                            </button>
                          )}
                        </div>
                      </div>
                    ) : (
                      <>
                        {field.type !== 'image' && (
                          <RichField
                            fieldId={field.id}
                            label={field.label}
                            value={doc.values[field.id] ?? ''}
                            placeholder={field.placeholder || 'Write your words here…'}
                            align={doc.fieldAlign?.[field.id] ?? 'left'}
                            minLines={
                              field.type === 'text'
                                ? 2
                                : field.type === 'number' || field.type === 'date'
                                  ? 1
                                  : 4
                            }
                            onFocus={() => {
                              setActive(field.id)
                              caret.current = { kind: 'value', field: field.id, start: 0, end: 0 }
                            }}
                            onRange={(fieldId, range) => {
                              fieldRanges.current[fieldId] = range
                            }}
                            onRoot={(fieldId, root) => {
                              refs.current[fieldId] = root
                            }}
                            onChange={(next) => {
                              const base = clone(current())
                              if ((base.values[field.id] ?? '') === next) return
                              base.values[field.id] = next
                              edit(base, `value-${field.id}`)
                            }}
                          />
                        )}
                        {images.map((image, index) => {
                          const isSelected =
                            editingImage?.fieldId === field.id && editingImage.index === index
                          return (
                          <figure
                            className={`doc-figure${isSelected ? ' is-selected' : ''}`}
                            key={`${image.imageId}-${index}`}
                            style={figureStyle(image)}
                            data-image-index={index}
                            onClick={(event) => {
                              event.stopPropagation()
                              setActive(field.id)
                              setSelectedImage({ fieldId: field.id, index })
                            }}
                          >
                            <img
                              src={`/api/images/${image.imageId}`}
                              alt={image.caption || 'Figure'}
                              style={figureImageStyle(image)}
                            />
                            <figcaption>
                              <strong>Figure {index + 1}.</strong>
                              {blockSource(image.blockId) && (
                                <span className="doc-credit">
                                  Photo: {blockSource(image.blockId)}
                                </span>
                              )}
                              <input
                                className="caption-input"
                                value={image.caption}
                                ref={(node) => {
                                  captionRefs.current[`${field.id}-${index}`] = node
                                }}
                                placeholder="Type the caption"
                                aria-label={`Caption for figure ${index + 1}`}
                                onFocus={(event) => {
                                  setActive(field.id)
                                  setSelectedImage({ fieldId: field.id, index })
                                  markCaret('caption', field.id, event.currentTarget, { index })
                                }}
                                onSelect={(event) =>
                                  markCaret('caption', field.id, event.currentTarget, { index })
                                }
                                onKeyUp={(event) =>
                                  markCaret('caption', field.id, event.currentTarget, { index })
                                }
                                onClick={(event) =>
                                  markCaret('caption', field.id, event.currentTarget, { index })
                                }
                                onChange={(event) => {
                                  markCaret('caption', field.id, event.currentTarget, { index })
                                  setCaption(field.id, index, event.target.value)
                                }}
                              />
                              <button
                                type="button"
                                className="link tiny no-print"
                                onClick={(event) => {
                                  event.stopPropagation()
                                  removePhoto(field.id, index)
                                  if (
                                    selectedImage?.fieldId === field.id &&
                                    selectedImage.index === index
                                  )
                                    setSelectedImage(null)
                                }}
                              >
                                Remove
                              </button>
                            </figcaption>
                          </figure>
                          )
                        })}
                        {field.type === 'image' && !images.length && (
                          <>
                            <p className="hint">
                              Use the Photo button on a source to add a picture here.
                            </p>
                            <button
                              type="button"
                              className="button secondary no-print"
                              onClick={() => setActive(field.id)}
                            >
                              Tap here for a photo
                            </button>
                          </>
                        )}
                      </>
                    )}
                    <div
                      className={`field-foot no-print${
                        field.words && fieldWordCount > field.words ? ' over' : ''
                      }`}
                    >
                      {field.words
                        ? `${fieldWordCount} / ${field.words} words`
                        : `${fieldWordCount} ${fieldWordCount === 1 ? 'word' : 'words'}`}
                      {fieldCited.length > 0 && (
                        <>
                          {' · '}
                          <button
                            type="button"
                            className="link tiny field-cites"
                            aria-expanded={openCites === field.id}
                            onClick={(event) => {
                              event.stopPropagation()
                              setOpenCites(openCites === field.id ? '' : field.id)
                            }}
                          >
                            {fieldCited.length} {fieldCited.length === 1 ? 'source' : 'sources'} cited here
                          </button>
                        </>
                      )}
                      {note && <span className="field-note"> · {note}</span>}
                    </div>
                    {openCites === field.id && fieldCited.length > 0 && (
                      <div
                        className="field-cites-list no-print"
                        onClick={(event) => event.stopPropagation()}
                      >
                        <ul>
                          {fieldCited.map((entry) => (
                            <li key={entry.number}>
                              <span className="cite-number">[{entry.number}]</span>
                              <a href={entry.block.url} target="_blank" rel="noreferrer noopener">
                                {entry.block.heading}
                              </a>
                              <span className="cite-source">{entry.block.sourceName}</span>
                              {entry.block.items[0]?.snippet && (
                                <p className="cite-snippet">
                                  {entry.block.items[0].snippet.slice(0, 160)}
                                </p>
                              )}
                            </li>
                          ))}
                        </ul>
                        <button
                          type="button"
                          className="link tiny"
                          onClick={() => setOpenCites('')}
                        >
                          Close
                        </button>
                      </div>
                    )}
                  </section>
                )
              })}

              {cited.length > 0 && (
                <section className="paper-sources">
                  <h2>Sources</h2>
                  <ol>
                    {cited.map((entry) => (
                      <li key={entry.block.id} value={entry.number}>
                        <span className="paper-source-title">{entry.block.heading}</span>
                        <span className="paper-source-url">{entry.block.url}</span>
                      </li>
                    ))}
                  </ol>
                </section>
              )}
            </div>
            <div className="source-layer">
              {sourceBoxes.map((box) => (
                <SourceBoxCard
                  key={box.id}
                  box={box}
                  block={report.blocks.find((entry) => entry.id === box.blockId)}
                  className={dragSource?.id === box.id ? 'dragging' : ''}
                  onPointerDown={(event) => startSourceDrag(event, box)}
                  controls={
                    <div className="source-box-controls no-print">
                      <span className="source-box-drag" title="Drag to move" aria-hidden="true">
                        ⠿ Drag
                      </span>
                      <button
                        type="button"
                        className="link tiny source-box-delete"
                        title="Remove source box"
                        aria-label="Remove source box"
                        onClick={() => removeSourceBox(box.id)}
                      >
                        ×
                      </button>
                    </div>
                  }
                />
              ))}
            </div>
          </article>

          {/* The printed page holds only the student's own words. */}
          <div className="print-only">
            <DocumentView
              report={report}
              template={template}
              doc={doc}
              showEmpty={doc.showEmpty === true}
              id="builder-print"
            />
          </div>

          {checklist.length > 0 && (
            <div className="builder-checklist no-print">
              <h2>Checklist</h2>
              {checklist.map((item, index) => {
                const field = fieldById(item.fieldId)
                const key = `${item.fieldId}:${index}`
                return (
                  <label key={key} className="inline toggle">
                    <input
                      type="checkbox"
                      checked={doc.checklist[key] === true}
                      onChange={(event) => {
                        const base = clone(doc)
                        base.checklist = { ...base.checklist, [key]: event.target.checked }
                        edit(base)
                      }}
                    />
                    <span>
                      {field ? `${field.label}: ` : ''}
                      {item.text}
                    </span>
                  </label>
                )
              })}
            </div>
          )}
        </section>
      </div>
    </main>
  )
}

