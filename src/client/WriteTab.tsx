import { useEffect, useState } from 'react'
import type { Report, ReportSummary, SearchSummary } from '../shared/types'
import type { Template } from '../shared/templates'
import { briefAsks, suggestTemplates, totalTarget } from '../shared/templates'
import { jsonPatch, jsonPost, request } from './api'

const when = (value: number) =>
  new Date(value).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  })

/** Write: reports in progress, and the start of a new written report. */
export function WriteTab() {
  const [reports, setReports] = useState<ReportSummary[]>([])
  const [searches, setSearches] = useState<SearchSummary[]>([])
  const [templates, setTemplates] = useState<Template[]>([])
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notesFor, setNotesFor] = useState<ReportSummary | null>(null)
  const [noteText, setNoteText] = useState('')
  const [notesBusy, setNotesBusy] = useState(false)
  const [notesError, setNotesError] = useState('')

  useEffect(() => {
    void (async () => {
      try {
        const [list, found, all] = await Promise.all([
          request<{ reports: ReportSummary[] }>('/api/reports'),
          request<{ searches: SearchSummary[] }>('/api/searches'),
          request<{ templates: Template[] }>('/api/templates'),
        ])
        setReports(list.reports)
        setSearches(found.searches)
        setTemplates(all.templates)
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not load your reports.')
      }
    })()
  }, [])

  async function openNotes(report: ReportSummary) {
    setError('')
    try {
      const result = await request<{ report: Report }>(`/api/reports/${report.id}`)
      setNoteText(result.report.notes ?? '')
      setNotesError('')
      setNotesFor(report)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not open the notes.')
    }
  }

  async function saveNotes() {
    if (!notesFor || notesBusy) return
    setNotesBusy(true)
    setNotesError('')
    try {
      const result = await request<{ report: Report }>(
        `/api/reports/${notesFor.id}`,
        jsonPatch({ notes: noteText }),
      )
      const hasNotes = Boolean(result.report.notes?.trim())
      setReports((list) =>
        list.map((entry) => (entry.id === notesFor.id ? { ...entry, hasNotes } : entry)),
      )
      setNotesFor(null)
    } catch (e) {
      setNotesError(e instanceof Error ? e.message : 'Could not save the notes.')
    } finally {
      setNotesBusy(false)
    }
  }

  return (
    <section className="write-tab">
      <div className="write-head">
        <h2>Your reports</h2>
        <div className="actions">
          <a className="button secondary" href="/templates">
            Templates
          </a>
          <button type="button" onClick={() => setOpen(true)}>
            New report
          </button>
        </div>
      </div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {!reports.length && (
        <p className="hint">No reports yet. Press New report and pick a template.</p>
      )}
      <ul className="write-list">
        {reports.map((report) => (
          <li key={report.id} className="write-card">
            <a
              className="write-card-title"
              href={report.templateId ? `/build/${report.id}` : `/report/${report.id}`}
            >
              {report.name}
            </a>
            <p className="write-meta">
              {report.templateName ? (
                <>
                  <span className="chip">{report.templateName}</span> {report.started ?? 0} of{' '}
                  {report.sections ?? 0} parts · {report.words ?? 0} words
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="chip notes-chip"
                    aria-label={`Open notes for ${report.name}`}
                    onClick={() => void openNotes(report)}
                  >
                    Notes{report.hasNotes ? ' ✓' : ''}
                  </button>{' '}
                  {report.blockCount}{' '}
                  {report.blockCount === 1 ? 'block' : 'blocks'}
                </>
              )}
            </p>
            <p className="write-meta">Started {when(report.createdAt)}</p>
          </li>
        ))}
      </ul>
      {open && (
        <NewReport
          searches={searches}
          templates={templates}
          busy={busy}
          onClose={() => setOpen(false)}
          onCreate={async (name, templateId, searchIds, includeAll) => {
            setBusy(true)
            setError('')
            try {
              const result = await request<{ report: Report }>(
                '/api/reports',
                jsonPost(
                  searchIds.length > 1
                    ? { name, templateId, searchIds, includeAll }
                    : { name, templateId, searchId: searchIds[0] },
                ),
              )
              window.location.href = `/build/${result.report.id}`
            } catch (e) {
              setError(e instanceof Error ? e.message : 'Could not make the report.')
              setBusy(false)
            }
          }}
        />
      )}
      {notesFor && (
        <div className="sheet" role="dialog" aria-modal="true" aria-label="Notes">
          <div className="sheet-card">
            <div className="settings-head">
              <h2>Your notes</h2>
              <button type="button" className="quiet" onClick={() => setNotesFor(null)}>
                Close
              </button>
            </div>
            <p className="hint">{notesFor.name}</p>
            <label className="field">
              <span>Write notes for yourself</span>
              <textarea
                rows={10}
                maxLength={20000}
                value={noteText}
                onChange={(event) => setNoteText(event.target.value)}
                placeholder="Type anything you want to remember about this report…"
              />
            </label>
            <p className="hint">These notes stay with this report. They do not print in the PDF.</p>
            {notesError && (
              <p role="alert" className="error">
                {notesError}
              </p>
            )}
            <div className="actions">
              <button type="button" disabled={notesBusy} onClick={() => void saveNotes()}>
                {notesBusy ? 'Saving…' : 'Save notes'}
              </button>
              <button type="button" className="secondary" onClick={() => setNotesFor(null)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}

function NewReport({
  searches,
  templates,
  busy,
  onClose,
  onCreate,
}: {
  searches: SearchSummary[]
  templates: Template[]
  busy: boolean
  onClose: () => void
  onCreate: (
    name: string,
    templateId: string,
    searchIds: string[],
    includeAll: boolean,
  ) => void
}) {
  const [name, setName] = useState('')
  const [brief, setBrief] = useState('')
  const [templateId, setTemplateId] = useState(templates[0]?.id ?? '')
  const [searchIds, setSearchIds] = useState<string[]>([])
  const [includeAll, setIncludeAll] = useState(false)
  // The template list can arrive after the dialog opens; pick the first then.
  useEffect(() => {
    if (!templateId && templates[0]) setTemplateId(templates[0].id)
  }, [templates, templateId])
  const suggested = suggestTemplates(brief)
  const template = templates.find((entry) => entry.id === templateId)
  const asked = template && brief ? briefAsks(brief, template) : []
  const ready = name.trim().length > 0 && Boolean(templateId) && !busy

  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-label="New report">
      <div className="sheet-card new-report">
        <div className="settings-head">
          <h2>New report</h2>
          <button type="button" className="quiet" onClick={onClose}>
            Close
          </button>
        </div>
        <label className="field">
          <span>Report name</span>
          <input
            value={name}
            maxLength={160}
            placeholder="Radish light trial"
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <label className="field">
          <span>Your assignment (optional)</span>
          <textarea
            rows={3}
            maxLength={4000}
            value={brief}
            placeholder="Paste what the teacher asked for. We suggest a template."
            onChange={(event) => setBrief(event.target.value)}
          />
        </label>
        <h3>Template</h3>
        <ul className="template-picks">
          {templates.map((entry) => {
            const best = suggested.some((item) => item.id === entry.id)
            return (
              <li key={entry.id}>
                <label className={best ? 'template-pick best' : 'template-pick'}>
                  <input
                    type="radio"
                    name="template"
                    checked={templateId === entry.id}
                    onChange={() => setTemplateId(entry.id)}
                  />
                  <span>
                    <strong>{entry.name}</strong>
                    {best && <span className="chip">Suggested</span>}
                    <span className="hint">{entry.purpose}</span>
                    <span className="hint">
                      {entry.fields.length} fields · {totalTarget(entry)} words
                    </span>
                  </span>
                </label>
              </li>
            )
          })}
        </ul>
        {asked.length > 0 && (
          <p className="hint">
            Your brief asks for {asked.join(', ')}, and this template has no such field. Add one in
            the template editor, or pick another template.
          </p>
        )}
        <h3>Sources (optional)</h3>
        {!searches.length && (
          <p className="hint">
            No search yet. Start writing now: every field waits for your words, and you can
            make a search for the next report.
          </p>
        )}
        <ul className="check-list">
          {searches.map((search) => (
            <li key={search.id}>
              <label>
                <input
                  type="checkbox"
                  checked={searchIds.includes(search.id)}
                  onChange={(event) =>
                    setSearchIds((ids) =>
                      event.target.checked
                        ? [...ids, search.id]
                        : ids.filter((id) => id !== search.id),
                    )
                  }
                />
                <span>
                  {search.name} · {search.ratedCount} rated
                </span>
              </label>
            </li>
          ))}
        </ul>
        {searchIds.length > 1 && (
          <label className="check-toggle">
            <input
              type="checkbox"
              checked={includeAll}
              onChange={(event) => setIncludeAll(event.target.checked)}
            />
            <span>Include all results (also unrated)</span>
          </label>
        )}
        <p className="hint">
          With two or more searches, the report puts the searches in order and takes only the
          blocks you rated, unless you tick Include all results.
        </p>
        <div className="actions">
          <button
            type="button"
            disabled={!ready}
            onClick={() => onCreate(name.trim(), templateId, searchIds, includeAll)}
          >
            {busy ? 'Building…' : 'Start writing'}
          </button>
          <button type="button" className="secondary" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  )
}
