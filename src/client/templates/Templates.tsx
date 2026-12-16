import { useEffect, useRef, useState } from 'react'
import type { Template, TemplateField, TemplatePart } from '../../shared/templates'
import {
  FIELD_TYPES,
  defaultParts,
  fieldId,
  fieldTypeName,
  totalTarget,
} from '../../shared/templates'
import { jsonPatch, jsonPost, request } from '../api'

const mmToPx = 3.7795

function sampleTemplate(): Template {
  return {
    id: '',
    name: 'My report',
    purpose: 'What this template is for.',
    style: 'plain',
    builtin: false,
    marginMm: 20,
    parts: defaultParts(),
    fields: [
      {
        id: 'body',
        label: 'Body',
        type: 'long',
        hint: 'Write here.',
        words: 0,
        required: false,
      },
    ],
  }
}

export function TemplateList() {
  const [templates, setTemplates] = useState<Template[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')

  useEffect(() => {
    void (async () => {
      try {
        const result = await request<{ templates: Template[] }>('/api/templates')
        setTemplates(result.templates)
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not load the templates.')
      }
    })()
  }, [])

  async function duplicate(template: Template) {
    setBusy(template.id)
    try {
      const result = await request<{ template: Template }>(
        '/api/templates',
        jsonPost({
          name: `${template.name} copy`.slice(0, 120),
          purpose: template.purpose,
          style: template.style,
          marginMm: template.marginMm,
          parts: template.parts,
          fields: template.fields,
        }),
      )
      window.location.href = `/templates/${result.template.id}`
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not copy that template.')
      setBusy('')
    }
  }

  async function remove(template: Template) {
    if (!window.confirm(`Delete "${template.name}"? Reports keep their text.`)) return
    setBusy(template.id)
    try {
      await request(`/api/templates/${template.id}`, { method: 'DELETE' })
      setTemplates((now) => now.filter((entry) => entry.id !== template.id))
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not delete that template.')
    } finally {
      setBusy('')
    }
  }

  return (
    <main className="templates-page">
      <div className="templates-head">
        <a href="/">← Workspace</a>
        <h1>Report templates</h1>
        <a className="button" href="/templates/new">
          New template
        </a>
      </div>
      <p className="hint">
        A template is a set of empty fields for your work. The built-in templates come from
        school report types. Make a copy to change one.
      </p>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <ul className="template-grid">
        {templates.map((template) => (
          <li key={template.id} className="template-card">
            <h2>{template.name}</h2>
            <p className="hint">{template.purpose}</p>
            <p className="template-meta">
              {template.fields.length} fields · {totalTarget(template)} words
              {template.builtin ? ' · built in' : ''}
            </p>
            <div className="actions">
              <a className="button secondary" href={`/templates/${template.id}`}>
                {template.builtin ? 'Look' : 'Edit'}
              </a>
              <button
                type="button"
                className="secondary"
                disabled={busy === template.id}
                onClick={() => void duplicate(template)}
              >
                Duplicate
              </button>
              {!template.builtin && (
                <button
                  type="button"
                  className="link danger"
                  disabled={busy === template.id}
                  onClick={() => void remove(template)}
                >
                  Delete
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </main>
  )
}

type Drag = {
  id: string
  startX: number
  startY: number
  xMm: number
  yMm: number
  wMm: number
  hMm: number
  mode: 'move' | 'size'
}

export function TemplateEditor({ templateId }: { templateId: string }) {
  const [template, setTemplate] = useState<Template | null>(null)
  const [error, setError] = useState('')
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState('')
  const [drag, setDrag] = useState<Drag | null>(null)
  const page = useRef<HTMLDivElement | null>(null)
  const isNew = templateId === 'new'

  useEffect(() => {
    let live = true
    void (async () => {
      if (isNew) {
        setTemplate(sampleTemplate())
        return
      }
      try {
        const result = await request<{ templates: Template[] }>('/api/templates')
        if (!live) return
        const found = result.templates.find((entry) => entry.id === templateId)
        if (!found) {
          setError('Template not found.')
          return
        }
        setTemplate(
          found.builtin
            ? { ...found, id: '', name: `${found.name} copy`, builtin: false }
            : found,
        )
      } catch (e) {
        if (live) setError(e instanceof Error ? e.message : 'Could not open the template.')
      }
    })()
    return () => {
      live = false
    }
  }, [templateId, isNew])

  useEffect(() => {
    if (!drag) return
    const move = (event: PointerEvent) => {
      // The page can be scaled down on a phone, so measure it as drawn.
      const px = page.current?.getBoundingClientRect().width || 210 * mmToPx
      const ratio = 210 / px
      const dx = (event.clientX - drag.startX) * ratio
      const dy = (event.clientY - drag.startY) * ratio
      const snap = (value: number) => Math.round(value / 5) * 5
      setTemplate((now) => {
        if (!now) return now
        const parts = now.parts.map((part) => {
          if (part.id !== drag.id) return part
          if (drag.mode === 'move')
            return {
              ...part,
              // The whole box stays on the page.
              xMm: Math.max(0, Math.min(210 - part.wMm, snap(drag.xMm + dx))),
              yMm: Math.min(292, Math.max(0, snap(drag.yMm + dy))),
            }
          return {
            ...part,
            wMm: Math.max(20, Math.min(210 - part.xMm, snap(drag.wMm + dx))),
            hMm: Math.max(6, Math.min(290, snap(drag.hMm + dy))),
          }
        })
        return { ...now, parts }
      })
    }
    const up = () => setDrag(null)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
  }, [drag])

  if (error)
    return (
      <main className="templates-page">
        <p role="alert" className="error">
          {error}
        </p>
        <a className="button" href="/templates">
          Back to the templates
        </a>
      </main>
    )
  if (!template) return <main className="templates-page">Loading the template…</main>

  function change(next: Partial<Template>) {
    setTemplate((now) => (now ? { ...now, ...next } : now))
  }

  function changeField(id: string, next: Partial<TemplateField>) {
    change({
      fields: template!.fields.map((field) =>
        field.id === id ? { ...field, ...next } : field,
      ),
    })
  }

  function addField(type: TemplateField['type'] = 'long') {
    const id = fieldId('new field', template!.fields.map((field) => field.id))
    change({
      fields: [
        ...template!.fields,
        {
          id,
          label: 'New field',
          type,
          hint: 'Say what to write here.',
          words: type === 'long' ? 150 : 0,
          required: true,
          columns: type === 'table' ? ['Column 1'] : undefined,
        },
      ],
    })
    setSelected(id)
  }

  function moveField(id: string, by: number) {
    const fields = [...template!.fields]
    const at = fields.findIndex((field) => field.id === id)
    const to = at + by
    if (at < 0 || to < 0 || to >= fields.length) return
    const [item] = fields.splice(at, 1)
    fields.splice(to, 0, item!)
    change({ fields })
  }

  function addPart(type: TemplatePart['type']) {
    const label = type === 'title' ? 'Title' : type === 'nameBlock' ? 'Name, date, course' : type === 'pageNumber' ? 'Page number' : 'Line'
    change({
      parts: [
        ...template!.parts,
        {
          id: `${type}-${template!.parts.length + 1}`,
          type,
          label,
          xMm: 20,
          yMm: 60,
          wMm: 170,
          hMm: type === 'divider' ? 4 : 10,
          align: type === 'pageNumber' ? 'center' : 'left',
          fontSize: type === 'title' ? 18 : 10,
          bold: type === 'title',
        },
      ],
    })
  }

  async function save() {
    setBusy(true)
    setStatus('')
    try {
      const body = {
        name: template!.name,
        purpose: template!.purpose,
        style: template!.style,
        marginMm: template!.marginMm,
        fields: template!.fields,
        parts: template!.parts,
      }
      if (template!.id) {
        await request(`/api/templates/${template!.id}`, jsonPatch(body))
        setStatus('Template saved.')
      } else {
        const result = await request<{ template: Template }>('/api/templates', jsonPost(body))
        window.location.href = `/templates/${result.template.id}`
      }
    } catch (e) {
      setStatus(e instanceof Error ? e.message : 'Could not save the template.')
    } finally {
      setBusy(false)
    }
  }

  const selectedPart = template.parts.find((part) => part.id === selected)

  return (
    <main className="templates-page editor">
      <div className="templates-head">
        <a href="/templates">← Templates</a>
        <input
          className="template-title-input"
          value={template.name}
          maxLength={120}
          aria-label="Template name"
          onChange={(event) => change({ name: event.target.value })}
        />
        <button type="button" disabled={busy} onClick={() => void save()}>
          {busy ? 'Saving…' : 'Save template'}
        </button>
      </div>
      {status && (
        <p className="notice" role="status">
          {status}
        </p>
      )}
      <p className="hint">
        Drag a box to move it. Use the corner handle to resize it. The fields run down the page
        under the fixed boxes.
      </p>
      <div className="template-editor">
        <div className="template-parts-box">
          <h2>Page parts</h2>
          <div className="actions">
            <button type="button" className="secondary" onClick={() => addPart('title')}>
              Title
            </button>
            <button type="button" className="secondary" onClick={() => addPart('nameBlock')}>
              Name block
            </button>
            <button type="button" className="secondary" onClick={() => addPart('pageNumber')}>
              Page number
            </button>
            <button type="button" className="secondary" onClick={() => addPart('divider')}>
              Line
            </button>
            <button type="button" className="secondary" onClick={() => addField('long')}>
              Field
            </button>
          </div>
          <h2>Page</h2>
          <label className="field">
            <span>Margin (mm)</span>
            <input
              type="number"
              min={10}
              max={40}
              value={template.marginMm}
              onChange={(event) => change({ marginMm: Number(event.target.value) })}
            />
          </label>
          <label className="field">
            <span>Look</span>
            <select
              value={template.style}
              onChange={(event) => change({ style: event.target.value === 'school' ? 'school' : 'plain' })}
            >
              <option value="plain">Plain</option>
              <option value="school">School</option>
            </select>
          </label>
          <h2>Fields</h2>
          <button type="button" onClick={() => addField('long')}>
            Add field
          </button>
          <ul className="field-list">
            {template.fields.map((field, index) => (
              <li
                key={field.id}
                className={selected === field.id ? 'on' : ''}
                onClick={() => setSelected(field.id)}
              >
                <span>{field.label}</span>
                <span className="hint">{fieldTypeName[field.type]}</span>
                <span className="field-reorder">
                  <button type="button" className="link tiny" onClick={() => moveField(field.id, -1)} disabled={index === 0}>
                    ↑
                  </button>
                  <button type="button" className="link tiny" onClick={() => moveField(field.id, 1)} disabled={index === template.fields.length - 1}>
                    ↓
                  </button>
                  <button
                    type="button"
                    className="link tiny danger"
                    onClick={() =>
                      change({ fields: template.fields.filter((entry) => entry.id !== field.id) })
                    }
                  >
                    ×
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </div>

        <div className="template-canvas-wrap">
          <div className="template-page" ref={page}>
            {template.parts.map((part) => (
              <div
                key={part.id}
                className={`template-part ${selected === part.id ? 'on' : ''}`}
                style={{
                  left: `${part.xMm}mm`,
                  top: `${part.yMm}mm`,
                  width: `${part.wMm}mm`,
                  minHeight: `${part.hMm}mm`,
                  textAlign: part.align,
                  fontSize: `${part.fontSize}pt`,
                  fontWeight: part.bold ? 650 : 400,
                }}
                onPointerDown={(event) => {
                  setSelected(part.id)
                  setDrag({
                    id: part.id,
                    startX: event.clientX,
                    startY: event.clientY,
                    xMm: part.xMm,
                    yMm: part.yMm,
                    wMm: part.wMm,
                    hMm: part.hMm,
                    mode: 'move',
                  })
                }}
              >
                {part.type === 'title' ? 'Report title' : part.label}
                <span
                  className="template-resize"
                  onPointerDown={(event) => {
                    event.stopPropagation()
                    setDrag({
                      id: part.id,
                      startX: event.clientX,
                      startY: event.clientY,
                      xMm: part.xMm,
                      yMm: part.yMm,
                      wMm: part.wMm,
                      hMm: part.hMm,
                      mode: 'size',
                    })
                  }}
                />
              </div>
            ))}
            <div
              className="template-body"
              style={{
                left: `${template.marginMm}mm`,
                // Start below the lowest fixed box, so a guide never covers one.
                top: `${Math.min(
                  200,
                  Math.max(
                    70,
                    ...template.parts.map((part) => part.yMm + part.hMm + 5),
                  ),
                )}mm`,
                width: `${210 - template.marginMm * 2}mm`,
              }}
            >
              Fields run here, in order:
              {template.fields.map((field) => (
                <p key={field.id}>
                  <strong>{field.label}</strong>
                  <span className="template-sample">
                    {' '}
                    {field.placeholder || field.hint || 'Write here.'}
                  </span>
                </p>
              ))}
            </div>
          </div>
        </div>

        <div className="template-settings">
          <h2>Selected</h2>
          {selectedPart ? (
            <>
              <label className="field">
                <span>Text</span>
                <input
                  value={selectedPart.label}
                  maxLength={80}
                  onChange={(event) =>
                    change({
                      parts: template.parts.map((part) =>
                        part.id === selectedPart.id ? { ...part, label: event.target.value } : part,
                      ),
                    })
                  }
                />
              </label>
              <label className="field">
                <span>Size (pt)</span>
                <input
                  type="number"
                  min={6}
                  max={48}
                  value={selectedPart.fontSize}
                  onChange={(event) =>
                    change({
                      parts: template.parts.map((part) =>
                        part.id === selectedPart.id
                          ? { ...part, fontSize: Number(event.target.value) }
                          : part,
                      ),
                    })
                  }
                />
              </label>
              <label className="field">
                <span>Align</span>
                <select
                  value={selectedPart.align}
                  onChange={(event) =>
                    change({
                      parts: template.parts.map((part) =>
                        part.id === selectedPart.id
                          ? { ...part, align: event.target.value as TemplatePart['align'] }
                          : part,
                      ),
                    })
                  }
                >
                  <option value="left">Left</option>
                  <option value="center">Centre</option>
                  <option value="right">Right</option>
                </select>
              </label>
              <div className="actions">
                <button
                  type="button"
                  className="secondary"
                  onClick={() =>
                    change({
                      parts: template.parts.map((part) =>
                        part.id === selectedPart.id ? { ...part, xMm: (210 - part.wMm) / 2 } : part,
                      ),
                    })
                  }
                >
                  Centre
                </button>
                <button
                  type="button"
                  className="secondary"
                  onClick={() =>
                    change({
                      parts: template.parts.map((part) =>
                        part.id === selectedPart.id
                          ? { ...part, xMm: template.marginMm, wMm: 210 - template.marginMm * 2 }
                          : part,
                      ),
                    })
                  }
                >
                  Full width
                </button>
                <button
                  type="button"
                  className="link danger"
                  onClick={() =>
                    change({ parts: template.parts.filter((part) => part.id !== selectedPart.id) })
                  }
                >
                  Delete box
                </button>
              </div>
            </>
          ) : null}

          {template.fields
            .filter((field) => field.id === selected)
            .map((field) => (
              <div key={field.id}>
                <label className="field">
                  <span>Label</span>
                  <input
                    value={field.label}
                    maxLength={80}
                    onChange={(event) => changeField(field.id, { label: event.target.value })}
                  />
                </label>
                <label className="field">
                  <span>What to write</span>
                  <input
                    value={field.hint}
                    maxLength={200}
                    onChange={(event) => changeField(field.id, { hint: event.target.value })}
                  />
                </label>
                <label className="field">
                  <span>Field type</span>
                  <select
                    value={field.type}
                    onChange={(event) => {
                      const type = event.target.value as TemplateField['type']
                      changeField(field.id, {
                        type,
                        columns: type === 'table' ? field.columns ?? ['Column 1'] : undefined,
                      })
                    }}
                  >
                    {FIELD_TYPES.map((type) => (
                      <option key={type} value={type}>
                        {fieldTypeName[type]}
                      </option>
                    ))}
                  </select>
                </label>
                {field.type === 'table' && (
                  <label className="field">
                    <span>Columns, one per comma</span>
                    <input
                      value={(field.columns ?? ['Column 1']).join(', ')}
                      onChange={(event) =>
                        changeField(field.id, {
                          columns: event.target.value
                            .split(',')
                            .map((column) => column.trim().slice(0, 40))
                            .filter(Boolean)
                            .slice(0, 8),
                        })
                      }
                    />
                  </label>
                )}
                <label className="field">
                  <span>Word target</span>
                  <input
                    type="number"
                    min={0}
                    max={5000}
                    value={field.words ?? 0}
                    onChange={(event) => changeField(field.id, { words: Number(event.target.value) })}
                  />
                </label>
                <label className="inline toggle">
                  <input
                    type="checkbox"
                    checked={field.required !== false}
                    onChange={(event) => changeField(field.id, { required: event.target.checked })}
                  />
                  <span>Required</span>
                </label>
              </div>
            ))}
          {!selectedPart && !template.fields.some((field) => field.id === selected) && (
            <p className="hint">Tap a box or a field to change it.</p>
          )}
        </div>
      </div>
    </main>
  )
}
