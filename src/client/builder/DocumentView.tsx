import type { CSSProperties, HTMLAttributes, ReactNode } from 'react'
import type { Report } from '../../shared/types'
import type { Template, TemplateField, TemplatePart } from '../../shared/templates'
import type { DocumentImage, ReportDocument, SourceBox } from '../../shared/document'
import { decodeRichText } from '../../shared/richText'
import {
  citedBlocks,
  fieldIsEmpty,
  normalizeSourceBoxes,
  partLayout,
  printedCaption,
  sourceBoxBottom,
} from '../../shared/document'

export const paperTitle = (doc: ReportDocument, template: Template): string =>
  doc.title || template.name

const partStyle = (part: TemplatePart, gapMm: number, leftMm: number, widthMm: number): CSSProperties => ({
  marginTop: gapMm ? `${gapMm}mm` : 0,
  marginLeft: `${leftMm}mm`,
  width: `${widthMm}mm`,
  textAlign: part.align,
  fontSize: `${part.fontSize}pt`,
  fontWeight: part.bold ? 650 : 400,
})

/** Width and side of a figure on the page. */
export const figureStyle = (image: DocumentImage): CSSProperties => {
  const width = Math.min(100, Math.max(25, image.width ?? 100))
  const align = image.align ?? 'center'
  return {
    width: `${width}%`,
    marginLeft: align === 'left' ? '0' : 'auto',
    marginRight: align === 'right' ? '0' : 'auto',
  }
}

/** Crop a figure to a fixed shape without changing the saved photo. */
export const figureImageStyle = (image: DocumentImage): CSSProperties | undefined => {
  if (image.crop === 'wide' || image.crop === 'square')
    return {
      width: '100%',
      aspectRatio: image.crop === 'wide' ? '16 / 9' : '1 / 1',
      objectFit: 'cover',
      maxHeight: 'none',
    }
  return undefined
}

/** Bold, italic and underline from simple <b>, <i> and <u> marks. */
function inlineText(text: string, prefix: string): ReactNode[] {
  const parts: ReactNode[] = []
  let rest = text
  let index = 0
  while (rest) {
    const open = rest.match(/<(b|i|u)>/i)
    if (!open || open.index === undefined) {
      parts.push(decodeRichText(rest))
      break
    }
    if (open.index > 0) parts.push(decodeRichText(rest.slice(0, open.index)))
    const tag = open[1]!.toLowerCase()
    const closeTag = `</${tag}>`
    const innerStart = open.index + open[0].length
    const closeIndex = rest.toLowerCase().indexOf(closeTag, innerStart)
    if (closeIndex === -1) {
      parts.push(decodeRichText(rest.slice(open.index)))
      break
    }
    const key = `${prefix}-${index++}`
    const children = inlineText(rest.slice(innerStart, closeIndex), key)
    if (tag === 'b') parts.push(<strong key={key}>{children}</strong>)
    else if (tag === 'u') parts.push(<u key={key}>{children}</u>)
    else parts.push(<em key={key}>{children}</em>)
    rest = rest.slice(closeIndex + closeTag.length)
  }
  return parts
}

/** Plain text, with optional simple marks for headings, lists and inline style. */
function FormattedText({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const blocks: ReactNode[] = []
  let paragraph: string[] = []
  let list: { type: 'ul' | 'ol'; items: string[] } | null = null
  let key = 0
  const flushParagraph = () => {
    if (!paragraph.length) return
    const body = paragraph.join('\n')
    if (body.trim())
      blocks.push(
        <p className="doc-text" key={`p-${key++}`}>
          {inlineText(body, `p-${key}`)}
        </p>,
      )
    paragraph = []
  }
  const flushList = () => {
    if (!list) return
    const items = list.items.map((item, index) => (
      <li key={index}>{inlineText(item, `li-${key}-${index}`)}</li>
    ))
    blocks.push(
      list.type === 'ul' ? (
        <ul className="doc-list" key={`l-${key++}`}>
          {items}
        </ul>
      ) : (
        <ol className="doc-list" key={`l-${key++}`}>
          {items}
        </ol>
      ),
    )
    list = null
  }
  for (const line of lines) {
    if (!line.trim()) {
      flushParagraph()
      flushList()
      continue
    }
    const heading = line.match(/^\s*#{1,3}\s+(.+)$/)
    if (heading) {
      flushParagraph()
      flushList()
      blocks.push(
        <h3 className="doc-heading" key={`h-${key++}`}>
          {inlineText(heading[1]!, `h-${key}`)}
        </h3>,
      )
      continue
    }
    const bullet = line.match(/^\s*[-*]\s+(.+)$/)
    if (bullet) {
      flushParagraph()
      if (list && list.type !== 'ul') flushList()
      if (!list) list = { type: 'ul', items: [] }
      list.items.push(bullet[1]!)
      continue
    }
    const number = line.match(/^\s*\d+[.)]\s+(.+)$/)
    if (number) {
      flushParagraph()
      if (list && list.type !== 'ol') flushList()
      if (!list) list = { type: 'ol', items: [] }
      list.items.push(number[1]!)
      continue
    }
    flushList()
    paragraph.push(line)
  }
  flushParagraph()
  flushList()
  return <>{blocks}</>
}

function Figures({
  images,
  imageSrc,
  blocks,
}: {
  images: DocumentImage[]
  imageSrc: (imageId: string) => string
  blocks: Report['blocks']
}) {
  return (
    <>
      {images.map((image, index) => {
        const block = blocks.find((entry) => entry.id === image.blockId)
        const credit = block ? (block.sourceName || block.heading) : ''
        return (
          <figure className="doc-figure" key={`${image.imageId}-${index}`} style={figureStyle(image)}>
            <img
              src={imageSrc(image.imageId)}
              alt={printedCaption(image.caption) || 'Figure'}
              style={figureImageStyle(image)}
            />
            <figcaption>
              <strong>Figure {index + 1}.</strong> {printedCaption(image.caption)}
              {credit && <span className="doc-credit">Photo: {credit}</span>}
            </figcaption>
          </figure>
        )
      })}
    </>
  )
}

/** A colored source box: search data, clearly marked as not the student's words. */
export function SourceBoxCard({
  box,
  block,
  imageSrc = (id) => `/api/images/${id}`,
  controls,
  className = '',
  style,
  ...rest
}: {
  box: SourceBox
  block?: Report['blocks'][number]
  imageSrc?: (imageId: string) => string
  controls?: ReactNode
} & HTMLAttributes<HTMLDivElement>) {
  const title = block?.heading || box.title
  const sourceName = block?.sourceName || box.sourceName
  const url = block?.url || box.url
  const imageId = box.imageId || block?.image?.id
  const kindLabel =
    box.kind === 'photo' ? 'Source photo' : box.kind === 'quote' ? 'Source quote' : 'Source text'
  return (
    <div
      className={`source-box ${className}`.trim()}
      aria-label={`${kindLabel} ${box.number}: ${title || 'source'}`}
      data-source-box={box.id}
      style={{
        left: `${box.x}cqw`,
        top: `${box.y}cqw`,
        width: `${box.w}cqw`,
        '--box-y': `${box.y}cqw`,
        ...style,
      } as CSSProperties}
      {...rest}
    >
      <div className="source-box-head">
        <span className="source-box-label">
          {kindLabel} [{box.number}] — not your words
        </span>
        {controls}
      </div>
      {title && (
        <p className="source-box-title">
          {url ? (
            <a href={url} target="_blank" rel="noreferrer noopener" draggable={false}>
              {title}
            </a>
          ) : (
            title
          )}
        </p>
      )}
      {sourceName && <p className="source-box-source">{sourceName}</p>}
      {box.text && <p className="source-box-text">{box.text}</p>}
      {imageId && (
        <img
          className="source-box-image"
          src={imageSrc(imageId)}
          alt={title || 'Source photo'}
          draggable={false}
        />
      )}
      <p className="source-box-cite">Cite as [{box.number}] in your own words.</p>
    </div>
  )
}

/** Free-positioned source boxes on the page, for print, share and the report view. */
export function SourceLayer({
  boxes,
  blocks,
  imageSrc,
}: {
  boxes: SourceBox[]
  blocks: Report['blocks']
  imageSrc: (imageId: string) => string
}) {
  if (!boxes.length) return null
  return (
    <div className="source-layer">
      {boxes.map((box) => (
        <SourceBoxCard
          key={box.id}
          box={box}
          block={blocks.find((entry) => entry.id === box.blockId)}
          imageSrc={imageSrc}
        />
      ))}
    </div>
  )
}

/** One field: the student's words, a table, or a photo. */
function FieldBody({
  field,
  doc,
  imageSrc,
  blocks,
}: {
  field: TemplateField
  doc: ReportDocument
  imageSrc: (imageId: string) => string
  blocks: Report['blocks']
}) {
  const images = doc.images[field.id] ?? []
  if (field.type === 'table') {
    const rows = (doc.tables[field.id] ?? []).filter((row) =>
      row.some((cell) => cell.trim()),
    )
    return (
      <>
        {rows.length > 0 && (
          <table className="doc-table">
            <thead>
              <tr>
                {(doc.tableColumns?.[field.id] ?? field.columns ?? ['Column 1']).map(
                  (column, index) => (
                    <th key={index}>{column}</th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex}>{cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <Figures images={images} imageSrc={imageSrc} blocks={blocks} />
      </>
    )
  }
  if (field.type === 'image')
    return <Figures images={images} imageSrc={imageSrc} blocks={blocks} />
  const text = (doc.values[field.id] ?? '').trim()
  const align = doc.fieldAlign?.[field.id]
  return (
    <>
      {text && (
        <div className="doc-formatted" style={align && align !== 'left' ? { textAlign: align } : undefined}>
          <FormattedText text={text} />
        </div>
      )}
      <Figures images={images} imageSrc={imageSrc} blocks={blocks} />
    </>
  )
}

/** The title and name boxes, laid out in the flow of the page. */
export function PageParts({
  template,
  title,
  header,
  nameSlot,
}: {
  template: Template
  title: string
  header: string[]
  /** The writing screen puts editable boxes in place of the plain name line. */
  nameSlot?: ReactNode
}) {
  const places = partLayout(template.parts, template.marginMm)
  if (!places.length) return null
  return (
    <div className="paper-parts">
      {places.map(({ part, gapMm, leftMm, widthMm }) => {
        const style = partStyle(part, gapMm, leftMm, widthMm)
        if (part.type === 'divider')
          return (
            <div key={part.id} style={style}>
              <span className="paper-divider" />
            </div>
          )
        if (part.type === 'title')
          return (
            <h1 key={part.id} className="paper-title" style={style}>
              {title}
            </h1>
          )
        if (part.type === 'nameBlock')
          return (
            <div key={part.id} className="paper-name" style={style}>
              {nameSlot ?? header.join(' · ')}
            </div>
          )
        return null
      })}
    </div>
  )
}

/** The report page: the same markup on screen, in print and for a teacher. */
export function DocumentView({
  report,
  template,
  doc,
  imageSrc = (id) => `/api/images/${id}`,
  showEmpty = false,
  id = 'document-page',
}: {
  report: Report
  template: Template
  doc: ReportDocument
  imageSrc?: (imageId: string) => string
  showEmpty?: boolean
  id?: string
}) {
  const cited = citedBlocks(report, doc)
  const header = [doc.header.name, doc.header.date, doc.header.course].filter(Boolean)
  const sourceBoxes = normalizeSourceBoxes(doc.sourceBoxes)
  const sourceBottom = sourceBoxBottom(sourceBoxes)

  return (
    <article className={`paper paper-${template.style}`} id={id}>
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
        <PageParts template={template} title={paperTitle(doc, template)} header={header} />
        {template.fields.map((field) => {
          const empty = fieldIsEmpty(doc, field)
          if (empty && (!showEmpty || !field.required)) return null
          return (
            <section className="paper-field" key={field.id}>
              <h2>{field.label}</h2>
              {empty ? (
                <p className="paper-empty">{field.label} — not written</p>
              ) : (
                <FieldBody field={field} doc={doc} imageSrc={imageSrc} blocks={report.blocks} />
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
      <SourceLayer boxes={sourceBoxes} blocks={report.blocks} imageSrc={imageSrc} />
    </article>
  )
}
