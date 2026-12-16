import { useEffect, useState } from 'react'
import type { Block, Report } from '../shared/types'
import type { Template } from '../shared/templates'
import { request } from './api'
import { DocumentView } from './builder/DocumentView'

const starText = (count: number) => `${'★'.repeat(count)}${'☆'.repeat(5 - count)}`

const shortDate = (value: number) =>
  new Date(value).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  })

/** What the student chose to keep on screen and in the PDF. */
type PrintChoice = {
  dropOneStar: boolean
  picked: Record<string, boolean>
  noImage: Record<string, boolean>
}

const emptyChoice: PrintChoice = { dropOneStar: false, picked: {}, noImage: {} }
const choiceKey = (reportId: string) => `search-blocks-print:${reportId}`

function loadChoice(reportId: string): PrintChoice {
  try {
    const raw = localStorage.getItem(choiceKey(reportId))
    if (!raw) return emptyChoice
    const value = JSON.parse(raw) as Partial<PrintChoice>
    return {
      dropOneStar: value.dropOneStar === true,
      picked:
        value.picked && typeof value.picked === 'object'
          ? (value.picked as Record<string, boolean>)
          : {},
      noImage:
        value.noImage && typeof value.noImage === 'object'
          ? (value.noImage as Record<string, boolean>)
          : {},
    }
  } catch {
    return emptyChoice
  }
}

function saveChoice(reportId: string, choice: PrintChoice) {
  try {
    localStorage.setItem(choiceKey(reportId), JSON.stringify(choice))
  } catch {
    // A full or blocked storage space must not break the report.
  }
}

export function ReportView({ reportId }: { reportId: string }) {
  const [report, setReport] = useState<Report | null>(null)
  const [template, setTemplate] = useState<Template | null>(null)
  const [error, setError] = useState('')
  const [choice, setChoice] = useState<PrintChoice>(() => loadChoice(reportId))
  const [chooserOpen, setChooserOpen] = useState(false)
  const { dropOneStar, picked, noImage } = choice

  useEffect(() => {
    let live = true
    void (async () => {
      try {
        const result = await request<{ report: Report }>(`/api/reports/${reportId}`)
        if (!live) return
        setReport(result.report)
        // A written report needs its template to print its fields.
        if (result.report.document) {
          const list = await request<{ templates: Template[] }>('/api/templates')
          const found = list.templates.find(
            (entry) => entry.id === result.report.templateId,
          )
          if (live && found) setTemplate(found)
        }
      } catch (e) {
        if (live) setError(e instanceof Error ? e.message : 'Could not open that report.')
      }
    })()
    return () => {
      live = false
    }
  }, [reportId])

  useEffect(() => {
    saveChoice(reportId, choice)
  }, [reportId, choice])

  if (error && !report)
    return (
      <main className="report">
        <p role="alert" className="error">
          {error}
        </p>
        <a className="button" href="/">
          Back to the workspace
        </a>
      </main>
    )

  if (!report) return <main className="report">Loading the report…</main>

  if (report.document && template) {
    return (
      <main className="report">
        <div className="report-tools no-print">
          <a href="/">← Back to the workspace</a>
          <div>
            <a className="button secondary" href={`/build/${report.id}`}>
              Change the writing
            </a>
            <button type="button" onClick={() => window.print()}>
              Print / Save as PDF
            </button>
          </div>
        </div>
        <p className="hint no-print">
          Choose “Save as PDF” in the print window. Empty fields stay out unless the writer turns
          on “Show empty fields”.
        </p>
        <DocumentView
          report={report}
          template={template}
          doc={report.document}
          showEmpty={report.document.showEmpty === true}
        />
      </main>
    )
  }

  const heading = report.fields.text || report.name
  const rated = report.blocks.filter((block) => block.stars > 0).length
  const included = (block: Block) =>
    picked[block.id] ?? (dropOneStar ? block.stars !== 1 : true)
  const shown = report.blocks.filter(included)
  const groups: { title: string; blocks: Block[] }[] = []
  for (const block of shown) {
    const title = block.section ?? ''
    const last = groups[groups.length - 1]
    if (last && last.title === title) last.blocks.push(block)
    else groups.push({ title, blocks: [block] })
  }
  const numbers = new Map(shown.map((block, index) => [block.id, index + 1]))
  const hasSections = groups.some((group) => group.title)
  const leftOut = report.blocks.length - shown.length
  const ratingOut = report.blocks.filter(
    (block) => !included(block) && block.stars === 1,
  ).length
  const manualOut = leftOut - ratingOut
  const reasons = [
    ratingOut > 0 ? `${ratingOut} by rating` : '',
    manualOut > 0 ? `${manualOut} by hand` : '',
  ]
    .filter(Boolean)
    .join(', ')
  const kind = report.fields.kind ?? 'web'
  const hasFields = Boolean(
    kind !== 'web' ||
      report.fields.names ||
      report.fields.location ||
      report.fields.include ||
      report.fields.exclude ||
      report.fields.from ||
      report.fields.to ||
      report.fields.documentName,
  )

  return (
    <main className="report">
      <div className="report-tools no-print">
        <a href="/">← Back to the workspace</a>
        <div>
          <label className="inline toggle">
            <input
              type="checkbox"
              checked={dropOneStar}
              onChange={(event) =>
                setChoice({ dropOneStar: event.target.checked, picked: {}, noImage })
              }
            />
            <span>Leave out 1-star blocks</span>
          </label>
          <button
            type="button"
            className="secondary"
            onClick={() => setChooserOpen(true)}
          >
            Change selection
          </button>
          <button type="button" onClick={() => window.print()}>
            Print / Save as PDF
          </button>
        </div>
      </div>

      <p className="hint no-print">
        Choose “Save as PDF” in the print window. The file holds your notes and you can send it
        to anyone.
      </p>

      <article id="report-document">
        <p className="report-kicker">Research Assistant · Research notes</p>
        <h1>{heading}</h1>
        <div className="report-rule" aria-hidden="true" />
        <p className="meta">
          {shown.length === report.blocks.length
            ? `${shown.length} ${shown.length === 1 ? 'block' : 'blocks'}`
            : `${shown.length} of ${report.blocks.length} blocks`}{' '}
          · {rated} rated · {hasSections ? 'grouped by search' : 'sorted by stars'} · saved{' '}
          {shortDate(report.createdAt)}
        </p>
        {leftOut > 0 && (
          <p className="print-note" role="status">
            {leftOut} {leftOut === 1 ? 'block is' : 'blocks are'} left out
            {reasons ? ` (${reasons})` : ''}.{' '}
            <button
              type="button"
              className="link no-print"
              onClick={() => setChooserOpen(true)}
            >
              Add one back
            </button>
          </p>
        )}
        {hasFields && (
          <div className="fields">
            <p className="fields-title">The search</p>
            {kind !== 'web' && (
              <p><strong>Find:</strong> {kind}</p>
            )}
            {report.fields.names && (
              <p><strong>Names:</strong> {report.fields.names}</p>
            )}
            {report.fields.location && (
              <p><strong>Locations:</strong> {report.fields.location}</p>
            )}
            {report.fields.include && (
              <p><strong>Include:</strong> {report.fields.include}</p>
            )}
            {report.fields.exclude && (
              <p><strong>Ignore:</strong> {report.fields.exclude}</p>
            )}
            {(report.fields.from || report.fields.to) && (
              <p>
                <strong>Dates:</strong> {report.fields.from || 'any'} to{' '}
                {report.fields.to || 'any'}
              </p>
            )}
            {report.fields.documentName && (
              <p><strong>Document:</strong> {report.fields.documentName}</p>
            )}
          </div>
        )}
        {report.imageUrl && <img className="query" src={report.imageUrl} alt="Search image" />}
        {groups.map((group, position) => (
          <div className="section" key={position}>
            {group.title && (
              <h2 className="section-title">Search: {group.title}</h2>
            )}
            {group.blocks.map((block) => (
              <section className="block" key={block.id}>
                <div className="block-head">
                  <p className="stars" aria-label={`${block.stars} of 5 stars`}>
                    {starText(block.stars)}
                  </p>
                  <div className="block-tools no-print">
                    {block.image && (
                      <button
                        type="button"
                        className="link tiny"
                        aria-pressed={Boolean(noImage[block.id])}
                        onClick={() =>
                          setChoice({
                            ...choice,
                            noImage: {
                              ...noImage,
                              [block.id]: !noImage[block.id],
                            },
                          })
                        }
                      >
                        {noImage[block.id] ? 'Show image' : 'No image in PDF'}
                      </button>
                    )}
                    <button
                      type="button"
                      className="link tiny"
                      onClick={() =>
                        setChoice({ ...choice, picked: { ...picked, [block.id]: false } })
                      }
                    >
                      Leave out
                    </button>
                  </div>
                </div>
                <h2>
                  <a href={block.url} target="_blank" rel="noreferrer noopener">
                    {block.heading}
                  </a>{' '}
                  <sup className="ref">[{numbers.get(block.id)}]</sup>
                </h2>
                <p className="source">{block.sourceName}</p>
                {block.note && <p className="note">{block.note}</p>}
                {block.image && !noImage[block.id] && (
                  <figure className="report-image">
                    <img
                      src={`/api/images/${block.image.id}`}
                      alt={block.image.alt || block.heading}
                    />
                    <figcaption>
                      Photo:{" "}
                      <a
                        href={block.image.sourceUrl}
                        target="_blank"
                        rel="noreferrer noopener"
                      >
                        {block.image.sourceName}
                      </a>{" "}
                      · {block.url}
                    </figcaption>
                  </figure>
                )}
                <ul className="items">
                  {block.items.map((item) => (
                    <li key={item.id}>
                      <a href={item.url} target="_blank" rel="noreferrer noopener">
                        {item.title}
                      </a>
                      {item.snippet && <p className="snippet">{item.snippet}</p>}
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        ))}
        {!report.blocks.length && <p>No blocks in this report.</p>}
        {report.blocks.length > 0 && !shown.length && (
          <p>No blocks are selected. Use Change selection to add one back.</p>
        )}

        {shown.length > 0 && (
          <section className="footnotes">
            <h2>Where the data came from</h2>
            <ol>
              {shown.map((block) => {
                const extra = block.items.filter((item) => item.url !== block.url)
                return (
                  <li key={block.id}>
                    <span className="fn-source">{block.heading}</span>
                    <span className="fn-url">{block.url}</span>
                    {extra.length > 0 && (
                      <ul className="fn-extra">
                        {extra.map((item) => (
                          <li key={item.id}>
                            <span className="fn-url">{item.url}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                    <span className="fn-accessed">
                      {block.sourceName} · accessed {shortDate(report.createdAt)}
                    </span>
                  </li>
                )
              })}
            </ol>
          </section>
        )}
      </article>

      {chooserOpen && (
        <div className="sheet" role="dialog" aria-modal="true" aria-label="Choose blocks">
          <div className="sheet-card">
            <h2>Blocks in this PDF</h2>
            <p className="hint">
              Untick a block to leave it out. Tick it to add it back. The stars stay as they are
              in this saved report.
            </p>
            <ul className="check-list">
              {report.blocks.map((block) => (
                <li key={block.id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={included(block)}
                      onChange={(event) =>
                        setChoice({
                          ...choice,
                          picked: { ...picked, [block.id]: event.target.checked },
                        })
                      }
                    />
                    <span>
                      <span className="stars-line" aria-hidden="true">
                        {starText(block.stars)}
                      </span>{' '}
                      {block.heading}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            <p className="hint">
              A saved report keeps its own stars. To change a rating, go back to the search and
              build a new report.
            </p>
            <div className="actions">
              <button type="button" onClick={() => setChooserOpen(false)}>
                Done
              </button>
              <a href="/">Back to the search</a>
            </div>
          </div>
        </div>
      )}
    </main>
  )
}
