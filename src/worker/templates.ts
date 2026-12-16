import type { Template, TemplateField, TemplatePart } from '../shared/templates'
import { FIELD_TYPES, builtinTemplates, findBuiltin } from '../shared/templates'
import type { TemplateRow } from './db'

const text = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.trim().slice(0, max) : ''

const number = (value: unknown, min: number, max: number, fallback: number): number => {
  const got = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(got)) return fallback
  return Math.min(max, Math.max(min, Math.round(got * 10) / 10))
}

const alignOf = (value: unknown): TemplatePart['align'] =>
  value === 'center' || value === 'right' ? value : 'left'

const partTypes: TemplatePart['type'][] = ['title', 'nameBlock', 'pageNumber', 'divider']

function readField(raw: unknown, taken: Set<string>): TemplateField | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const input = raw as Record<string, unknown>
  const id = text(input.id, 40).toLowerCase()
  const label = text(input.label, 80)
  const type = FIELD_TYPES.includes(input.type as TemplateField['type'])
    ? (input.type as TemplateField['type'])
    : null
  if (!id || !/^[a-z0-9][a-z0-9-]*$/.test(id) || taken.has(id) || !label || !type) return null
  taken.add(id)
  const checklist = Array.isArray(input.checklist)
    ? (input.checklist as unknown[])
        .map((item) => text(item, 120))
        .filter(Boolean)
        .slice(0, 5)
    : []
  const columns = Array.isArray(input.columns)
    ? (input.columns as unknown[]).map((item) => text(item, 40)).filter(Boolean).slice(0, 8)
    : []
  return {
    id,
    label,
    type,
    hint: text(input.hint, 200),
    placeholder: text(input.placeholder, 200) || undefined,
    words: number(input.words, 0, 5000, 0),
    required: input.required !== false,
    checklist,
    columns: type === 'table' ? (columns.length ? columns : ['Column 1']) : undefined,
  }
}

function readPart(raw: unknown, taken: Set<string>): TemplatePart | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const input = raw as Record<string, unknown>
  const id = text(input.id, 40).toLowerCase()
  const type = partTypes.includes(input.type as TemplatePart['type'])
    ? (input.type as TemplatePart['type'])
    : null
  if (!id || !/^[a-z0-9][a-z0-9-]*$/.test(id) || taken.has(id) || !type) return null
  taken.add(id)
  return {
    id,
    type,
    label: text(input.label, 80) || type,
    xMm: number(input.xMm, 0, 210, 20),
    yMm: number(input.yMm, 0, 297, 20),
    wMm: number(input.wMm, 5, 210, 170),
    hMm: number(input.hMm, 4, 297, 10),
    align: alignOf(input.align),
    fontSize: number(input.fontSize, 6, 48, 11),
    bold: input.bold === true,
  }
}

/** Check a template the student sent from the editor. */
export function readTemplate(raw: unknown, baseId?: string): Template | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const input = raw as Record<string, unknown>
  const name = text(input.name, 120)
  if (!name) return null
  const rawFields = Array.isArray(input.fields) ? (input.fields as unknown[]) : []
  if (!rawFields.length || rawFields.length > 40) return null
  const fieldIds = new Set<string>()
  const fields: TemplateField[] = []
  for (const rawField of rawFields) {
    const field = readField(rawField, fieldIds)
    if (!field) return null
    fields.push(field)
  }
  const rawParts = Array.isArray(input.parts) ? (input.parts as unknown[]) : []
  const partIds = new Set<string>()
  const parts: TemplatePart[] = []
  for (const rawPart of rawParts.slice(0, 40)) {
    const part = readPart(rawPart, partIds)
    if (!part) return null
    parts.push(part)
  }
  return {
    id: baseId ?? text(input.id, 40) ?? '',
    name,
    purpose: text(input.purpose, 200),
    style: input.style === 'school' ? 'school' : 'plain',
    fields,
    parts,
    marginMm: number(input.marginMm, 10, 40, 20),
  }
}

export function parseTemplateRow(row: TemplateRow): Template | null {
  let spec: unknown
  try {
    spec = JSON.parse(row.spec)
  } catch {
    return null
  }
  const template = readTemplate(
    { ...(spec as Record<string, unknown>), name: row.name },
    row.id,
  )
  if (!template) return null
  template.purpose = row.purpose || template.purpose
  template.style = row.style === 'school' ? 'school' : template.style
  return template
}

/** The template named in a report, from the built-ins or from this account. */
export async function findTemplate(
  db: D1Database,
  owner: string,
  id: string,
): Promise<Template | null> {
  const builtin = findBuiltin(id)
  if (builtin) return builtin
  if (!id) return null
  const row = await db
    .prepare('SELECT * FROM templates WHERE id = ? AND owner_sub = ?')
    .bind(id, owner)
    .first<TemplateRow>()
  return row ? parseTemplateRow(row) : null
}

export async function listTemplates(db: D1Database, owner: string): Promise<Template[]> {
  const rows = await db
    .prepare('SELECT * FROM templates WHERE owner_sub = ? ORDER BY updated_at DESC LIMIT 60')
    .bind(owner)
    .all<TemplateRow>()
  const mine = rows.results
    .map(parseTemplateRow)
    .filter((template): template is Template => Boolean(template))
  return [...builtinTemplates, ...mine]
}
