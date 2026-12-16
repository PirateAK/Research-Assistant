import type { Block } from './types'
import type { Template, TemplateField, TemplatePart } from './templates'

export type ImageAlign = 'left' | 'center' | 'right'
export type ImageCrop = 'original' | 'wide' | 'square'

/** A saved picture under a field, with its caption and layout choices. */
export type DocumentImage = {
  imageId: string
  blockId: string
  caption: string
  /** Width as a percent of the page text width (25 to 100). */
  width?: number
  align?: ImageAlign
  crop?: ImageCrop
}

/**
 * A colored source box in the report. It holds search data, not the student's
 * words. The student can drag it anywhere on the page or delete it when it is
 * no longer needed. It prints with a Source label so a teacher can see what is
 * not the student's own work.
 */
export type SourceBox = {
  id: string
  blockId: string
  /** The field the box sits under. */
  fieldId: string
  kind: 'text' | 'quote' | 'photo'
  title: string
  text: string
  imageId?: string
  sourceName: string
  url: string
  /** The number the student can cite in their own words. */
  number: number
  /** Position and width as a percent of the page width, so screen and print agree. */
  x: number
  y: number
  w: number
}

export type ReportDocument = {
  templateId: string
  title: string
  header: { name: string; date: string; course: string }
  values: Record<string, string>
  tables: Record<string, string[][]>
  /** The column names of each table, after the student adds or removes one. */
  tableColumns?: Record<string, string[]>
  images: Record<string, DocumentImage[]>
  /** Per-field text alignment, when it is not left. */
  fieldAlign?: Record<string, 'left' | 'center' | 'right'>
  /** Block ids in the order the student first cited them. */
  citations: string[]
  /** Colored source boxes. They print with a Source label, not as student words. */
  sourceBoxes?: SourceBox[]
  checklist: Record<string, boolean>
  /** Print empty required fields as a draft check. */
  showEmpty?: boolean
}

export const MAX_DOCUMENT_BYTES = 300_000
export const MAX_FIELDS = 40
export const MAX_TABLES = 20
export const MAX_CITATIONS = 100
export const MAX_FIELD_CHARS = 20_000
export const MAX_SOURCE_BOXES = 40
export const MAX_SOURCE_BOX_TEXT = 4_000

const clampNumber = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value))

/** Give a source box a safe place on the page, or keep its saved place on it. */
const placeSourceBox = (
  box: { x?: unknown; y?: unknown; w?: unknown },
  index: number,
): { x: number; y: number; w: number } => {
  const w = clampNumber(
    typeof box.w === 'number' && Number.isFinite(box.w) ? box.w : 44,
    15,
    90,
  )
  const x = clampNumber(
    typeof box.x === 'number' && Number.isFinite(box.x) ? box.x : 52 + (index % 3) * 4,
    0,
    100 - w,
  )
  const y = clampNumber(
    typeof box.y === 'number' && Number.isFinite(box.y) ? box.y : 18 + (index % 5) * 8,
    0,
    500,
  )
  return { x, y, w }
}

/** Give older source boxes a place on the page, and keep every box on the page. */
export function normalizeSourceBoxes(boxes: SourceBox[] | undefined): SourceBox[] {
  return (boxes ?? []).map((box, index) => ({ ...box, ...placeSourceBox(box, index) }))
}

/** Extra page-width units kept under a box for its label and bottom edge. */
const SOURCE_BOX_BOTTOM_ALLOWANCE = 65

/** Lowest point of the source boxes, as a percent of the page width. */
export function sourceBoxBottom(boxes: SourceBox[]): number {
  return boxes.reduce((max, box) => Math.max(max, box.y + SOURCE_BOX_BOTTOM_ALLOWANCE), 0)
}

export function emptyDocument(template: Template, title: string): ReportDocument {
  const tables: Record<string, string[][]> = {}
  const tableColumns: Record<string, string[]> = {}
  for (const field of template.fields) {
    if (field.type === 'table') {
      const columns = [...(field.columns ?? ['Column 1'])]
      tableColumns[field.id] = columns
      tables[field.id] = [columns.map(() => '')]
    }
  }
  return {
    templateId: template.id,
    title,
    header: { name: '', date: '', course: '' },
    values: {},
    tables,
    tableColumns,
    images: {},
    citations: [],
    sourceBoxes: [],
    checklist: {},
  }
}

export function countWords(text: string | undefined): number {
  const clean = (text ?? '')
    // Formatting marks are not student words: inline tags and line prefixes.
    .replace(/<\/?(?:b|i|u)>/gi, '')
    .replace(/^[ \t]*(?:#{1,3}|[-*]|\d+[.)])[ \t]+/gm, '')
    .trim()
  return clean ? clean.split(/\s+/).length : 0
}

/** The numbers the student's own text uses, for example [2]. */
export function usedCitationNumbers(doc: ReportDocument): Set<number> {
  const used = new Set<number>()
  const scan = (text: string | undefined) => {
    for (const match of (text ?? '').matchAll(/\[(\d{1,3})\]/g)) used.add(Number(match[1]))
  }
  for (const value of Object.values(doc.values)) scan(value)
  for (const rows of Object.values(doc.tables))
    for (const row of rows) for (const cell of row) scan(cell)
  for (const list of Object.values(doc.images))
    for (const image of list) scan(image.caption)
  return used
}

/** All the student's text in one field: words, table cells and captions. */
export function fieldText(doc: ReportDocument, fieldId: string): string {
  const parts: string[] = [doc.values[fieldId] ?? '']
  for (const row of doc.tables[fieldId] ?? []) for (const cell of row) parts.push(cell)
  for (const image of doc.images[fieldId] ?? []) parts.push(image.caption)
  return parts.join('\n')
}

export function documentWords(doc: ReportDocument, template: Template): number {
  let words = 0
  for (const field of template.fields) {
    if (field.type === 'table') {
      for (const row of doc.tables[field.id] ?? [])
        for (const cell of row) words += countWords(cell)
    } else if (field.type !== 'image') {
      words += countWords(doc.values[field.id])
    }
  }
  return words
}

/** True when a field holds nothing the student typed or added. */
export function fieldIsEmpty(doc: ReportDocument, field: TemplateField): boolean {
  const figures = (doc.images[field.id] ?? []).length
  if (field.type === 'table')
    return figures === 0 && !(doc.tables[field.id] ?? []).some((row) => row.some((cell) => cell.trim()))
  if (field.type === 'image') return figures === 0
  // A photo with a typed caption is content too, even with no words around it.
  return figures === 0 && !(doc.values[field.id] ?? '').trim()
}

export function startedFields(doc: ReportDocument, template: Template): number {
  return template.fields.filter((field) => !fieldIsEmpty(doc, field)).length
}

export function fieldWords(doc: ReportDocument, template: Template, fieldId: string): number {
  const field = template.fields.find((entry) => entry.id === fieldId)
  if (!field) return 0
  if (field.type === 'table')
    return (doc.tables[fieldId] ?? []).reduce(
      (sum, row) => sum + row.reduce((rowSum, cell) => rowSum + countWords(cell), 0),
      0,
    )
  return countWords(doc.values[fieldId])
}

/** A short note for a field that needs the student's attention. */
export function fieldNote(
  doc: ReportDocument,
  template: Template,
  fieldId: string,
): string {
  const field = template.fields.find((entry) => entry.id === fieldId)
  if (!field) return ''
  const text = doc.values[fieldId] ?? ''
  if (field.type === 'table') {
    const rows = doc.tables[fieldId] ?? []
    if (!rows.length || rows.every((row) => row.every((cell) => !cell.trim())))
      return 'No rows yet'
    return ''
  }
  if (field.type === 'image') {
    if (!(doc.images[fieldId] ?? []).length) return 'No photo yet'
  }
  // A photo without a caption still saves; say so, and never block the save.
  if ((doc.images[fieldId] ?? []).some((image) => !image.caption.trim())) return 'Add a caption'
  if (field.type === 'image') return ''
  if (field.required && !text.trim()) return 'Not written yet'
  if (field.type === 'number' && text.trim() && !/^-?\d+([.,]\d+)?$/.test(text.trim()))
    return 'Use a number, for example 2.1'
  if (field.type === 'date' && text.trim() && !/^\d{1,4}[./-]\d{1,2}[./-]\d{1,4}$/.test(text.trim()) && !/^\d{1,2} [A-Za-z]+ \d{4}$/.test(text.trim()))
    return 'Use a date, for example 12 March 2026'
  // A citation in a table cell or a caption counts for this field too.
  if (fieldText(doc, fieldId).trim() && !/\[\d{1,3}\]/.test(fieldText(doc, fieldId)))
    return 'No source here yet'
  return ''
}

/** A fixed box on the page, put into the flow so screen and print agree. */
export type PartPlace = {
  part: TemplatePart
  /** Space above the box, in millimetres. */
  gapMm: number
  /** Space to the left of the text column, in millimetres. */
  leftMm: number
  widthMm: number
}

/**
 * The title and name boxes keep the place and size the writer chose, but they
 * sit in the text flow. A printed page then looks the same on every page.
 */
export function partLayout(parts: TemplatePart[], marginMm: number): PartPlace[] {
  const fixed = parts
    .filter((part) => part.type === 'title' || part.type === 'nameBlock' || part.type === 'divider')
    .sort((a, b) => a.yMm - b.yMm)
  const column = Math.max(40, 210 - marginMm * 2)
  let previousBottom = marginMm
  return fixed.map((part) => {
    const gapMm = Math.max(0, Math.round(part.yMm - previousBottom))
    previousBottom = part.yMm + part.hMm
    const leftMm = Math.min(
      Math.max(0, Math.round(part.xMm - marginMm)),
      Math.max(0, column - 20),
    )
    const widthMm = Math.min(Math.max(20, part.wMm), column - leftMm)
    return { part, gapMm, leftMm, widthMm }
  })
}

/** A quote for a field: the source words, short enough to sit in a box, and its number. */
export const MAX_QUOTE_CHARS = 240
export function quoteFor(
  snippet: string | undefined,
  heading: string,
  number: number,
): string {
  const clean = (snippet || heading).replace(/"/g, '').replace(/\s+/g, ' ').trim()
  const short =
    clean.length > MAX_QUOTE_CHARS
      ? `${clean.slice(0, MAX_QUOTE_CHARS).replace(/\s+\S*$/, '')}…`
      : clean
  return `"${short}" [${number}]`
}

/** A figure caption prints only the writer's words. */
export function printedCaption(caption: string | undefined): string {
  return (caption ?? '').trim()
}

/** The sources whose numbers appear in the student's text, first use first. */
export function citedBlocks(
  report: { blocks: Block[] },
  doc: ReportDocument,
): { number: number; block: Block }[] {
  const used = usedCitationNumbers(doc)
  return doc.citations
    .map((blockId, index) => ({
      number: index + 1,
      block: report.blocks.find((block) => block.id === blockId),
    }))
    .filter((entry): entry is { number: number; block: Block } => Boolean(entry.block))
    .filter((entry) => used.has(entry.number))
}

/** Which copy of a field holds what, for the save-conflict warning. */
export type FieldDiff = {
  fieldId: string
  label: string
  status: 'same' | 'differs' | 'mine-only' | 'other-only'
  mine: string
  other: string
}

/** The normal form of a field, for reading and for comparing two copies. */
function fieldContent(
  doc: ReportDocument,
  field: TemplateField,
): { key: string; text: string } {
  if (field.type === 'table') {
    const rows = (doc.tables[field.id] ?? [])
      .filter((row) => row.some((cell) => cell.trim()))
      .map((row) => row.map((cell) => cell.trim()))
    return {
      key: JSON.stringify(rows),
      text: rows.map((row) => row.filter(Boolean).join(' · ')).join('\n'),
    }
  }
  if (field.type === 'image') {
    const figures = doc.images[field.id] ?? []
    return {
      key: JSON.stringify(figures.map((figure) => figure.caption.trim())),
      text: figures.length ? `${figures.length} photo${figures.length === 1 ? '' : 's'}` : '',
    }
  }
  const text = (doc.values[field.id] ?? '').trim()
  return { key: text, text }
}

/** Which fields differ between the copy on this page and the copy on the server. */
export function fieldDiffs(
  mine: ReportDocument,
  other: ReportDocument,
  template: Template,
): FieldDiff[] {
  const diffs = template.fields.map((field) => {
    const here = fieldContent(mine, field)
    const there = fieldContent(other, field)
    const status: FieldDiff['status'] =
      here.key === there.key
        ? 'same'
        : !here.key
          ? 'other-only'
          : !there.key
            ? 'mine-only'
            : 'differs'
    return { fieldId: field.id, label: field.label, status, mine: here.text, other: there.text }
  })
  const mineBoxes = mine.sourceBoxes ?? []
  const otherBoxes = other.sourceBoxes ?? []
  if (JSON.stringify(mineBoxes) !== JSON.stringify(otherBoxes)) {
    const count = (boxes: SourceBox[]) =>
      `${boxes.length} source ${boxes.length === 1 ? 'box' : 'boxes'}`
    diffs.push({
      fieldId: '__source_boxes__',
      label: 'Source boxes',
      status: !mineBoxes.length ? 'other-only' : !otherBoxes.length ? 'mine-only' : 'differs',
      mine: count(mineBoxes),
      other: count(otherBoxes),
    })
  }
  return diffs
}

/** One thing the writer can fix before the report goes to a teacher. */
export type HandInCheck = {
  id: string
  fieldId: string
  /** Which figure has no caption, when kind is caption. */
  captionIndex?: number
  message: string
}

/**
 * A short list of things to look at before the writer hands the report in.
 * It never changes the text and never stops a save.
 */
export function handInChecks(
  report: { blocks: Block[] },
  doc: ReportDocument,
  template: Template,
): HandInCheck[] {
  const checks: HandInCheck[] = []
  const cited = new Set(citedBlocks(report, doc).map((entry) => entry.number))
  for (const field of template.fields) {
    const words = fieldWords(doc, template, field.id)
    const rows = doc.tables[field.id] ?? []
    const figures = doc.images[field.id] ?? []
    if (field.required && fieldIsEmpty(doc, field)) {
      const missing =
        field.type === 'table'
          ? 'has no rows yet.'
          : field.type === 'image'
            ? 'has no photo yet.'
            : 'has no words yet.'
      checks.push({
        id: `empty:${field.id}`,
        fieldId: field.id,
        message: `${field.label} ${missing}`,
      })
    } else if (field.words && words > 0 && words * 2 < field.words) {
      // Far below the target means less than half of it.
      checks.push({
        id: `short:${field.id}`,
        fieldId: field.id,
        message: `${field.label} has ${words} of ${field.words} words.`,
      })
    }
    const texts =
      field.type === 'table'
        ? rows.flat()
        : field.type === 'image'
          ? figures.map((image) => image.caption)
          : [doc.values[field.id] ?? '']
    const missingSources = new Set<number>()
    for (const text of texts)
      for (const match of text.matchAll(/\[(\d{1,3})\]/g)) {
        const number = Number(match[1])
        if (!cited.has(number)) missingSources.add(number)
      }
    for (const number of [...missingSources].sort((a, b) => a - b))
      checks.push({
        id: `source:${field.id}:${number}`,
        fieldId: field.id,
        message: `${field.label}: [${number}] has no source.`,
      })
    figures.forEach((figure, index) => {
      if (figure.caption.trim()) return
      checks.push({
        id: `caption:${field.id}:${index}`,
        fieldId: field.id,
        captionIndex: index,
        message: `${field.label}: figure ${index + 1} has no caption.`,
      })
    })
  }
  return checks
}

export function citationOf(doc: ReportDocument, blockId: string): number {
  const index = doc.citations.indexOf(blockId)
  if (index >= 0) return index + 1
  doc.citations.push(blockId)
  return doc.citations.length
}

/** Copy the document and check every part of it. */
export function readDocument(raw: unknown, template: Template): ReportDocument | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const input = raw as Record<string, unknown>
  const text = (value: unknown, max: number): string =>
    typeof value === 'string' ? value.slice(0, max) : ''
  const doc = emptyDocument(template, text(input.title, 160))
  const header = (input.header ?? {}) as Record<string, unknown>
  doc.header = {
    name: text(header.name, 120),
    date: text(header.date, 120),
    course: text(header.course, 120),
  }
  const values = (input.values ?? {}) as Record<string, unknown>
  for (const field of template.fields) {
    if (field.type === 'table' || field.type === 'image') continue
    doc.values[field.id] = text(values[field.id], MAX_FIELD_CHARS)
  }
  const storedAlign = (input.fieldAlign ?? {}) as Record<string, unknown>
  const keptAlign: Record<string, 'left' | 'center' | 'right'> = {}
  for (const field of template.fields) {
    if (field.type === 'table' || field.type === 'image') continue
    const value = storedAlign[field.id]
    if (value === 'left' || value === 'center' || value === 'right') keptAlign[field.id] = value
  }
  if (Object.keys(keptAlign).length) doc.fieldAlign = keptAlign
  const tables = (input.tables ?? {}) as Record<string, unknown>
  const storedColumns = (input.tableColumns ?? {}) as Record<string, unknown>
  let tableCount = 0
  for (const field of template.fields) {
    if (field.type !== 'table') continue
    if (tableCount >= MAX_TABLES) break
    // The student may have added or removed a column since the template.
    const saved = Array.isArray(storedColumns[field.id])
      ? (storedColumns[field.id] as unknown[])
          .filter((name): name is string => typeof name === 'string')
          .map((name) => name.slice(0, 60))
          .slice(0, 8)
      : []
    const names = saved.length ? saved : [...(field.columns ?? ['Column 1'])]
    const columns = Math.max(1, Math.min(8, names.length))
    doc.tableColumns = { ...doc.tableColumns, [field.id]: names.slice(0, columns) }
    const rawRows = Array.isArray(tables[field.id]) ? (tables[field.id] as unknown[]) : []
    doc.tables[field.id] = rawRows.slice(0, 200).map((row) => {
      const cells = Array.isArray(row) ? (row as unknown[]) : []
      return Array.from({ length: columns }, (_, index) =>
        typeof cells[index] === 'string' ? (cells[index] as string).slice(0, 1000) : '',
      )
    })
    tableCount++
  }
  const images = (input.images ?? {}) as Record<string, unknown>
  let imageCount = 0
  doc.images = {}
  for (const [fieldId, list] of Object.entries(images)) {
    if (!Array.isArray(list) || imageCount >= 40) continue
    const kept: DocumentImage[] = []
    for (const entry of list as unknown[]) {
      if (!entry || typeof entry !== 'object' || imageCount >= 40) break
      const row = entry as Record<string, unknown>
      const imageId = text(row.imageId, 80)
      const blockId = text(row.blockId, 80)
      if (!imageId || !blockId) continue
      const image: DocumentImage = { imageId, blockId, caption: text(row.caption, 1000) }
      if (typeof row.width === 'number' && Number.isFinite(row.width))
        image.width = Math.round(Math.min(100, Math.max(25, row.width)))
      if (row.align === 'left' || row.align === 'center' || row.align === 'right')
        image.align = row.align
      if (row.crop === 'original' || row.crop === 'wide' || row.crop === 'square')
        image.crop = row.crop
      kept.push(image)
      imageCount++
    }
    if (kept.length) doc.images[fieldId.slice(0, 60)] = kept
  }
  const citations = Array.isArray(input.citations) ? (input.citations as unknown[]) : []
  doc.citations = citations
    .filter((value): value is string => typeof value === 'string')
    .slice(0, MAX_CITATIONS)
  const boxes = Array.isArray(input.sourceBoxes) ? (input.sourceBoxes as unknown[]) : []
  const keptBoxes: SourceBox[] = []
  for (const entry of boxes.slice(0, MAX_SOURCE_BOXES)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const row = entry as Record<string, unknown>
    const fieldId = text(row.fieldId, 60)
    if (!template.fields.some((field) => field.id === fieldId)) continue
    const blockId = text(row.blockId, 80)
    if (!blockId) continue
    const kind: SourceBox['kind'] =
      row.kind === 'quote' || row.kind === 'photo' ? row.kind : 'text'
    const number =
      typeof row.number === 'number' && Number.isFinite(row.number)
        ? Math.max(1, Math.min(1000, Math.floor(row.number)))
        : 1
    const place = placeSourceBox(row, keptBoxes.length)
    keptBoxes.push({
      id: text(row.id, 80) || `source-${Math.random().toString(36).slice(2)}`,
      blockId,
      fieldId,
      kind,
      title: text(row.title, 300),
      text: text(row.text, MAX_SOURCE_BOX_TEXT),
      imageId: text(row.imageId, 80) || undefined,
      sourceName: text(row.sourceName, 200),
      url: text(row.url, 1000),
      number,
      ...place,
    })
  }
  doc.sourceBoxes = keptBoxes
  const checklist = (input.checklist ?? {}) as Record<string, unknown>
  doc.checklist = {}
  for (const [id, value] of Object.entries(checklist))
    if (value === true) doc.checklist[id.slice(0, 80)] = true
  doc.showEmpty = input.showEmpty === true
  return doc
}

const paraphrase = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** The plain text of the report, for copy and for a teacher's read. */
export function documentMarkdown(
  doc: ReportDocument,
  template: Template,
  blocks: Block[],
  citationsLabel = 'Sources',
): string {
  const lines: string[] = [`# ${doc.title || 'Report'}`]
  const header = [doc.header.name, doc.header.date, doc.header.course].filter(Boolean)
  if (header.length) lines.push('', header.join(' · '))
  for (const field of template.fields) {
    if (field.type === 'table') {
      const rows = (doc.tables[field.id] ?? []).filter((row) => row.some((cell) => cell.trim()))
      if (!rows.length) continue
      lines.push('', `## ${field.label}`)
      const columns = doc.tableColumns?.[field.id] ?? field.columns ?? ['Column 1']
      lines.push(`| ${columns.join(' | ')} |`)
      lines.push(`| ${columns.map(() => '---').join(' | ')} |`)
      for (const row of rows) lines.push(`| ${row.join(' | ')} |`)
      continue
    }
    const text = paraphrase(doc.values[field.id] ?? '')
    if (text) lines.push('', `## ${field.label}`, '', text)
    for (const image of doc.images[field.id] ?? [])
      lines.push('', `![${image.caption || field.label}](/api/images/${image.imageId})`, image.caption)
    for (const box of (doc.sourceBoxes ?? []).filter((entry) => entry.fieldId === field.id)) {
      lines.push('', `> Source [${box.number}] — not your words`, `> ${box.title}`)
      if (box.text) lines.push(`> ${box.text}`)
      if (box.sourceName) lines.push(`> ${box.sourceName}`)
    }
  }
  const used = usedCitationNumbers(doc)
  const cited = doc.citations
    .map((blockId, index) => ({ blockId, number: index + 1 }))
    .filter((entry) => used.has(entry.number))
  if (cited.length) {
    lines.push('', `## ${citationsLabel}`)
    for (const entry of cited) {
      const block = blocks.find((item) => item.id === entry.blockId)
      if (!block) continue
      lines.push(`${entry.number}. ${block.heading} — ${block.url}`)
    }
  }
  return `${lines.join('\n')}\n`
}
