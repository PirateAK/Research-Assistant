import { useEffect, useState } from 'react'
import type { Report } from '../shared/types'
import type { Template } from '../shared/templates'
import { DocumentView } from './builder/DocumentView'

/** A read-only report page for a teacher. It needs no sign-in. */
export function ShareView({ token }: { token: string }) {
  const [report, setReport] = useState<Report | null>(null)
  const [template, setTemplate] = useState<Template | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let live = true
    void (async () => {
      try {
        const response = await fetch(`/share/report/${encodeURIComponent(token)}`)
        const body = (await response.json().catch(() => null)) as
          | { report: Report; template: Template | null; error?: string }
          | null
        if (!live) return
        if (!response.ok || !body?.report) {
          setError(body?.error || 'This link is not valid.')
          return
        }
        setReport(body.report)
        setTemplate(body.template)
      } catch {
        if (live) setError('Could not open this report.')
      }
    })()
    return () => {
      live = false
    }
  }, [token])

  if (error)
    return (
      <main className="report">
        <p role="alert" className="error">
          {error}
        </p>
      </main>
    )
  if (!report) return <main className="report">Loading the report…</main>

  return (
    <main className="report share">
      <div className="report-tools no-print">
        <span className="chip">Read-only copy</span>
        <span className="hint">{report.name}</span>
        <button type="button" onClick={() => window.print()}>
          Print / Save as PDF
        </button>
      </div>
      {report.document && template ? (
        <DocumentView
          report={report}
          template={template}
          doc={report.document}
          showEmpty={report.document.showEmpty === true}
          imageSrc={(imageId) => `/share/image/${encodeURIComponent(token)}/${imageId}`}
        />
      ) : (
        <article className="paper paper-plain">
          <div className="paper-flow" style={{ padding: '20mm' }}>
            <h1 className="paper-title">{report.name}</h1>
            <p className="hint">These are research notes.</p>
            {report.blocks.map((block) => (
              <section className="paper-field" key={block.id}>
                <h2>
                  <a href={block.url} target="_blank" rel="noreferrer noopener">
                    {block.heading}
                  </a>
                </h2>
                <p className="hint">{block.sourceName}</p>
                {block.note && <p className="doc-text">{block.note}</p>}
                {block.image && (
                  <img
                    className="doc-figure"
                    src={`/share/image/${encodeURIComponent(token)}/${block.image.id}`}
                    alt={block.image.alt || block.heading}
                  />
                )}
              </section>
            ))}
          </div>
        </article>
      )}
    </main>
  )
}
