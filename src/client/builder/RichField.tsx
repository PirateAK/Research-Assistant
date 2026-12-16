import {
  useEffect,
  useLayoutEffect,
  useRef,
  type ClipboardEvent as ReactClipboardEvent,
} from 'react'
import {
  decodeRichText,
  encodeRichText,
  type RichBlockKind,
} from '../../shared/richText'

export type { RichBlockKind } from '../../shared/richText'
export type InlineStyleTag = 'strong' | 'em' | 'u'

type LineStyle = { bold?: boolean; italic?: boolean; underline?: boolean }
type Segment = { text: string; style: LineStyle }

type Line = { kind: RichBlockKind | 'plain'; inline: string }

const BLOCK_TAGS = new Set(['DIV', 'P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI'])

const styleKey = (style: LineStyle) =>
  `${style.bold ? 'b' : ''}${style.italic ? 'i' : ''}${style.underline ? 'u' : ''}`

function pushText(segments: Segment[], text: string, style: LineStyle) {
  if (!text) return
  const last = segments[segments.length - 1]
  if (last && styleKey(last.style) === styleKey(style)) last.text += text
  else segments.push({ text, style: { ...style } })
}

function nextStyle(node: Element, style: LineStyle): LineStyle {
  const next = { ...style }
  const tag = node.tagName
  if (tag === 'B' || tag === 'STRONG') next.bold = true
  else if (tag === 'I' || tag === 'EM') next.italic = true
  else if (tag === 'U') next.underline = true
  else if (node instanceof HTMLElement) {
    const weight = node.style.fontWeight
    if (weight === 'bold' || weight === 'bolder' || Number(weight) >= 600) next.bold = true
    if (node.style.fontStyle === 'italic' || node.style.fontStyle === 'oblique') next.italic = true
    if (
      (node.style.textDecorationLine || node.style.textDecoration || '').includes('underline')
    )
      next.underline = true
  }
  return next
}

function renderSegments(segments: Segment[]): string {
  return segments
    .map(({ text, style }) => {
      let out = encodeRichText(text)
      if (style.underline) out = `<u>${out}</u>`
      if (style.italic) out = `<i>${out}</i>`
      if (style.bold) out = `<b>${out}</b>`
      return out
    })
    .join('')
}

function isTrailingBr(br: Node, line: Element): boolean {
  let node = br.nextSibling
  while (node && node.nodeType === Node.TEXT_NODE && !(node.nodeValue ?? '').trim()) {
    node = node.nextSibling
  }
  if (node) return false
  const before = (line.textContent ?? '').replace(/\u200b/g, '').trim()
  if (!before) return true
  let prev = br.previousSibling
  while (prev && prev.nodeType === Node.TEXT_NODE && !(prev.nodeValue ?? '').trim()) {
    prev = prev.previousSibling
  }
  return Boolean(prev && prev.nodeName === 'BR')
}

/** Read one line element, splitting on real line breaks inside it. */
function serializeLineParts(line: Element): string[] {
  const segments: Segment[] = []
  const parts: string[] = []
  const flush = () => {
    parts.push(renderSegments(segments))
    segments.length = 0
  }
  const walk = (node: Node, style: LineStyle) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.nodeValue ?? '').replace(/\u00a0/g, ' ').replace(/\u200b/g, '')
      const pieces = text.split('\n')
      pieces.forEach((piece, index) => {
        if (index > 0) flush()
        pushText(segments, piece, style)
      })
      return
    }
    if (!(node instanceof Element)) return
    if (node.tagName === 'BR') {
      if (!isTrailingBr(node, line)) flush()
      return
    }
    const next = nextStyle(node, style)
    for (const child of Array.from(node.childNodes)) walk(child, next)
  }
  for (const child of Array.from(line.childNodes)) walk(child, {})
  parts.push(renderSegments(segments))
  return parts
}

function kindOf(line: Element): RichBlockKind | 'plain' {
  if (line.classList.contains('rf-heading')) return 'heading'
  if (line.classList.contains('rf-bullet')) return 'bullet'
  if (line.classList.contains('rf-number')) return 'number'
  return 'plain'
}

function collectLines(root: HTMLElement, out: Line[]) {
  const addLine = (el: Element, kind: RichBlockKind | 'plain') => {
    serializeLineParts(el).forEach((inline, index) => {
      // Soft line breaks keep heading style; list markers stay on the first line.
      const partKind =
        index === 0 || kind === 'plain' || kind === 'heading' ? kind : 'plain'
      out.push({ kind: partKind, inline })
    })
  }
  for (const child of Array.from(root.childNodes)) {
    if (child instanceof Element && BLOCK_TAGS.has(child.tagName)) {
      addLine(child, kindOf(child))
      continue
    }
    if (child.nodeType === Node.TEXT_NODE && !(child.nodeValue ?? '').trim()) continue
    // Stray inline content at the root becomes its own line.
    const wrapper = root.ownerDocument.createElement('div')
    wrapper.appendChild(child.cloneNode(true))
    addLine(wrapper, 'plain')
  }
}

/** Write the saved value into the editable box as styled lines. */
export function renderRichInto(root: HTMLElement, value: string) {
  const doc = root.ownerDocument
  const lines = value.replace(/\r\n?/g, '\n').split('\n')
  const built: HTMLElement[] = []
  let number = 0
  for (const raw of lines) {
    let kind: RichBlockKind | 'plain' = 'plain'
    let content = raw
    const heading = raw.match(/^\s*#{1,3}\s+(.*)$/)
    if (heading) {
      kind = 'heading'
      content = heading[1]!
    } else {
      const bullet = raw.match(/^\s*[-*]\s+(.*)$/)
      if (bullet) {
        kind = 'bullet'
        content = bullet[1]!
      } else {
        const numbered = raw.match(/^\s*\d+[.)]\s+(.*)$/)
        if (numbered) {
          kind = 'number'
          content = numbered[1]!
        }
      }
    }
    const line = doc.createElement('div')
    line.className = 'rf-line'
    if (kind === 'heading') line.classList.add('rf-heading')
    else if (kind === 'bullet') line.classList.add('rf-bullet')
    else if (kind === 'number') {
      number += 1
      line.classList.add('rf-number')
      line.dataset.n = String(number)
    } else number = 0
    appendInline(line, content, doc)
    if (!line.firstChild) line.appendChild(doc.createElement('br'))
    built.push(line)
  }
  root.replaceChildren(...built)
  refreshNumbers(root)
}

function appendInline(parent: Node, text: string, doc: Document): void {
  let rest = text
  while (rest) {
    const open = rest.match(/<(b|i|u)>/i)
    if (!open || open.index === undefined) {
      parent.appendChild(doc.createTextNode(decodeRichText(rest)))
      break
    }
    if (open.index > 0)
      parent.appendChild(doc.createTextNode(decodeRichText(rest.slice(0, open.index))))
    const tag = open[1]!.toLowerCase()
    const closeTag = `</${tag}>`
    const innerStart = open.index + open[0].length
    const closeIndex = rest.toLowerCase().indexOf(closeTag, innerStart)
    if (closeIndex === -1) {
      parent.appendChild(doc.createTextNode(decodeRichText(rest.slice(open.index))))
      break
    }
    const el = doc.createElement(tag === 'b' ? 'strong' : tag === 'i' ? 'em' : 'u')
    appendInline(el, rest.slice(innerStart, closeIndex), doc)
    parent.appendChild(el)
    rest = rest.slice(closeIndex + closeTag.length)
  }
}

function lineElements(root: HTMLElement): HTMLElement[] {
  return Array.from(root.children).filter(
    (el): el is HTMLElement => el instanceof HTMLElement && el.classList.contains('rf-line'),
  )
}

function refreshNumbers(root: HTMLElement) {
  let number = 0
  for (const line of lineElements(root)) {
    if (line.classList.contains('rf-number')) {
      number += 1
      line.dataset.n = String(number)
    } else number = 0
  }
}

/** Keep the editable box in the line shape the rest of the app reads. */
function normalizeRich(root: HTMLElement) {
  const doc = root.ownerDocument
  for (const el of Array.from(root.children)) {
    if (BLOCK_TAGS.has(el.tagName) && !el.classList.contains('rf-line'))
      el.classList.add('rf-line')
  }
  // Any inline or text node that sits directly in the box belongs to a line.
  let wrapper: HTMLElement | null = null
  for (const node of Array.from(root.childNodes)) {
    if (node instanceof HTMLElement && (node.classList.contains('rf-line') || BLOCK_TAGS.has(node.tagName))) {
      wrapper = null
      continue
    }
    if (node.nodeType === Node.TEXT_NODE && !(node.nodeValue ?? '').trim() && lineElements(root).length) {
      root.removeChild(node)
      continue
    }
    if (!wrapper) {
      wrapper = doc.createElement('div')
      wrapper.className = 'rf-line'
      root.insertBefore(wrapper, node)
    }
    wrapper.appendChild(node)
  }
  if (!lineElements(root).length) {
    const line = doc.createElement('div')
    line.className = 'rf-line'
    if (!root.textContent?.trim()) line.appendChild(doc.createElement('br'))
    else line.textContent = root.textContent
    root.replaceChildren(line)
  }
  refreshNumbers(root)
}

/** Save the editable box as the same markup used by print and share. */
export function serializeRich(root: HTMLElement): string {
  const lines: Line[] = []
  collectLines(root, lines)
  const out: string[] = []
  let number = 0
  for (const line of lines) {
    if (line.kind === 'plain') {
      number = 0
      out.push(line.inline)
      continue
    }
    if (!line.inline.trim()) {
      number = 0
      out.push('')
      continue
    }
    if (line.kind === 'heading') {
      number = 0
      out.push(`## ${line.inline}`)
    } else if (line.kind === 'bullet') {
      number = 0
      out.push(`- ${line.inline}`)
    } else {
      number += 1
      out.push(`${number}. ${line.inline}`)
    }
  }
  return out.join('\n')
}

function currentRichRange(root: HTMLElement): Range | null {
  const doc = root.ownerDocument
  const sel = doc.getSelection()
  if (!sel || !sel.rangeCount) return null
  const range = sel.getRangeAt(0)
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null
  return range.cloneRange()
}

function endOfLineRange(line: HTMLElement): Range {
  const range = line.ownerDocument.createRange()
  const child = line.firstChild
  if (line.childNodes.length === 1 && child?.nodeName === 'BR') {
    range.setStart(line, 0)
    range.collapse(true)
  } else {
    range.selectNodeContents(line)
    range.collapse(false)
  }
  return range
}

/** Keep a caret inside a line, even when it was saved at the box boundary. */
function placeInsideLine(root: HTMLElement, range: Range): Range {
  const lines = lineElements(root)
  if (lines.some((line) => line.contains(range.startContainer))) return range
  const target = lines.find((line) => line.contains(range.endContainer)) ?? lines[lines.length - 1]
  return target ? endOfLineRange(target) : range
}

/** Put the selection back inside the box, or at the end when there was none. */
function restoreRange(root: HTMLElement, saved: Range | null): Range {
  root.focus()
  let range: Range | null = null
  if (saved && root.contains(saved.startContainer) && root.contains(saved.endContainer))
    range = placeInsideLine(root, saved.cloneRange())
  if (!range) {
    const lines = lineElements(root)
    const last = lines[lines.length - 1]
    range = last ? endOfLineRange(last) : root.ownerDocument.createRange()
    if (!last) {
      range.selectNodeContents(root)
      range.collapse(false)
    }
  }
  const sel = root.ownerDocument.getSelection()
  sel?.removeAllRanges()
  sel?.addRange(range)
  return range
}

function clearPlaceholderBr(line: HTMLElement) {
  if (line.childNodes.length === 1 && line.firstChild?.nodeName === 'BR') line.replaceChildren()
}

function closestLine(root: HTMLElement, node: Node): HTMLElement | null {
  return (
    lineElements(root).find((line) => line === node || line.contains(node)) ?? null
  )
}

/** Insert plain text at the caret and return the selection after it. */
export function insertRichText(
  root: HTMLElement,
  saved: Range | null,
  text: string,
): Range {
  normalizeRich(root)
  const doc = root.ownerDocument
  let range = restoreRange(root, saved)
  const startLine = closestLine(root, range.startContainer)
  const endLine = closestLine(root, range.endContainer)
  if (!startLine || !endLine) return range.cloneRange()
  let suffix: DocumentFragment | null = null
  if (!range.collapsed) {
    if (startLine !== endLine) {
      // Join the two lines where the selection is removed, like a text box.
      range.deleteContents()
      const fragment = doc.createDocumentFragment()
      const children = Array.from(endLine.childNodes)
      const realText = children.some(
        (node) => node.nodeName !== 'BR' && (node.textContent ?? '').length > 0,
      )
      for (const child of children) {
        if (realText || child.nodeName !== 'BR') fragment.appendChild(child)
      }
      endLine.remove()
      if (fragment.childNodes.length) suffix = fragment
      if (!startLine.contains(range.startContainer)) {
        range = doc.createRange()
        range.selectNodeContents(startLine)
        range.collapse(false)
      }
    } else {
      range.deleteContents()
    }
  }
  const target = closestLine(root, range.startContainer) ?? startLine
  if (range.collapsed) clearPlaceholderBr(target)
  // Keep any words after the caret, and put them on the last inserted line.
  const tailRange = doc.createRange()
  tailRange.setStart(range.startContainer, range.startOffset)
  tailRange.setEnd(target, target.childNodes.length)
  const tail = tailRange.extractContents()
  if (tail.childNodes.length) {
    if (suffix) suffix.appendChild(tail)
    else suffix = tail
  }
  const parts = text.replace(/\r\n?/g, '\n').split('\n')
  let caretNode: Node | null = null
  let line = target
  for (let index = 0; index < parts.length; index += 1) {
    if (index > 0) {
      const nextLine = doc.createElement('div')
      nextLine.className = target.className
      line.after(nextLine)
      line = nextLine
      range = doc.createRange()
      range.setStart(nextLine, 0)
      range.collapse(true)
    }
    const node = doc.createTextNode(parts[index]!)
    range.insertNode(node)
    const after = doc.createRange()
    after.setStartAfter(node)
    after.collapse(true)
    range = after
    caretNode = node
  }
  if (suffix) {
    range.insertNode(suffix)
    if (caretNode?.parentNode) {
      const beforeSuffix = doc.createRange()
      beforeSuffix.setStartAfter(caretNode)
      beforeSuffix.collapse(true)
      range = beforeSuffix
    }
  }
  normalizeRich(root)
  const sel = doc.getSelection()
  sel?.removeAllRanges()
  if (range.startContainer.isConnected) sel?.addRange(range)
  return range.cloneRange()
}

/** Wrap or unwrap the selected words in bold, italic or underline. */
export function toggleInlineRich(
  root: HTMLElement,
  saved: Range | null,
  tag: InlineStyleTag,
  placeholder: string,
): { status: 'added' | 'applied' | 'removed'; range: Range } {
  normalizeRich(root)
  const range = restoreRange(root, saved)
  const doc = root.ownerDocument
  const sel = doc.getSelection()
  if (range.collapsed) {
    const line = lineElements(root).find((el) => el.contains(range.startContainer))
    if (line) clearPlaceholderBr(line)
    const el = doc.createElement(tag)
    el.textContent = placeholder
    range.insertNode(el)
    const next = doc.createRange()
    next.selectNodeContents(el)
    sel?.removeAllRanges()
    sel?.addRange(next)
    normalizeRich(root)
    return { status: 'added', range: next.cloneRange() }
  }
  const command = tag === 'strong' ? 'bold' : tag === 'em' ? 'italic' : 'underline'
  let active = false
  try {
    active = typeof doc.queryCommandState === 'function' && doc.queryCommandState(command)
  } catch {
    active = false
  }
  let done = false
  try {
    if (typeof doc.execCommand === 'function') {
      doc.execCommand('styleWithCSS', false, 'false')
      done = doc.execCommand(command, false)
    }
  } catch {
    done = false
  }
  if (!done) {
    try {
      const wrapper = doc.createElement(tag)
      wrapper.appendChild(range.extractContents())
      range.insertNode(wrapper)
      range.selectNodeContents(wrapper)
      sel?.removeAllRanges()
      sel?.addRange(range)
    } catch {
      return { status: active ? 'removed' : 'applied', range: currentRichRange(root) ?? range }
    }
  }
  normalizeRich(root)
  return {
    status: active ? 'removed' : 'applied',
    range: currentRichRange(root) ?? range.cloneRange(),
  }
}

function lineTouched(line: HTMLElement, range: Range): boolean {
  const startIn = line.contains(range.startContainer)
  const endIn = line.contains(range.endContainer)
  if (range.collapsed) return startIn
  if (startIn && endIn) return true
  if (endIn && !startIn && range.endContainer === line && range.endOffset === 0) return false
  if (startIn && !endIn && range.startContainer === line && range.startOffset === line.childNodes.length)
    return false
  return startIn || endIn || range.intersectsNode(line)
}

/** Add or remove a heading, bullet or number style on the chosen lines. */
export function toggleBlockRich(
  root: HTMLElement,
  saved: Range | null,
  kind: RichBlockKind,
): { status: 'applied' | 'removed'; range: Range } {
  normalizeRich(root)
  const range = restoreRange(root, saved)
  const lines = lineElements(root)
  let touched = lines.filter((line) => lineTouched(line, range))
  if (!touched.length) {
    const at = lines.find((line) => line.contains(range.startContainer)) ?? lines[lines.length - 1]
    if (at) touched = [at]
  }
  const className =
    kind === 'heading' ? 'rf-heading' : kind === 'bullet' ? 'rf-bullet' : 'rf-number'
  const filled = touched.filter((line) => (line.textContent ?? '').trim())
  const allMarked = filled.length > 0 && filled.every((line) => line.classList.contains(className))
  for (const line of touched) {
    if (allMarked) line.classList.remove(className)
    else {
      line.classList.remove('rf-heading', 'rf-bullet', 'rf-number')
      line.classList.add(className)
    }
  }
  refreshNumbers(root)
  return {
    status: allMarked ? 'removed' : 'applied',
    range: currentRichRange(root) ?? range.cloneRange(),
  }
}

type RichFieldProps = {
  fieldId: string
  label: string
  value: string
  placeholder: string
  align: 'left' | 'center' | 'right'
  minLines: number
  onChange: (next: string) => void
  onFocus: () => void
  onRange: (fieldId: string, range: Range | null) => void
  onRoot: (fieldId: string, root: HTMLDivElement | null) => void
}

export function RichField({
  fieldId,
  label,
  value,
  placeholder,
  align,
  minLines,
  onChange,
  onFocus,
  onRange,
  onRoot,
}: RichFieldProps) {
  const ref = useRef<HTMLDivElement | null>(null)
  const changeRef = useRef(onChange)
  const rangeRef = useRef(onRange)
  const focusRef = useRef(onFocus)
  const rootRef = useRef(onRoot)
  changeRef.current = onChange
  rangeRef.current = onRange
  focusRef.current = onFocus
  rootRef.current = onRoot

  useLayoutEffect(() => {
    const root = ref.current
    if (!root) return
    const current = root.childElementCount ? serializeRich(root) : null
    if (current === value) return
    renderRichInto(root, value)
  }, [value])

  const saveRange = () => {
    const root = ref.current
    if (!root) return
    const range = currentRichRange(root)
    if (range) rangeRef.current(fieldId, range)
  }

  useEffect(() => {
    const root = ref.current
    if (!root) return
    rootRef.current(fieldId, root)
    const doc = root.ownerDocument
    doc.addEventListener('selectionchange', saveRange)
    return () => {
      doc.removeEventListener('selectionchange', saveRange)
      rootRef.current(fieldId, null)
    }
  }, [fieldId])

  const handleInput = () => {
    const root = ref.current
    if (!root) return
    normalizeRich(root)
    changeRef.current(serializeRich(root))
    saveRange()
  }

  const handlePaste = (event: ReactClipboardEvent<HTMLDivElement>) => {
    event.preventDefault()
    const root = ref.current
    if (!root) return
    const text = event.clipboardData.getData('text/plain')
    if (!text) return
    insertRichText(root, currentRichRange(root), text)
    changeRef.current(serializeRich(root))
    saveRange()
  }

  return (
    <div
      ref={ref}
      className="field-input rich-field"
      contentEditable
      suppressContentEditableWarning
      role="textbox"
      aria-multiline="true"
      aria-label={label}
      data-placeholder={placeholder}
      data-empty={value === '' ? 'true' : 'false'}
      style={{ textAlign: align, minHeight: `${Math.max(1, minLines) * 1.5}em` }}
      onFocus={() => {
        focusRef.current()
        saveRange()
      }}
      onInput={handleInput}
      onPaste={handlePaste}
      onBlur={saveRange}
      onKeyUp={saveRange}
      onMouseUp={saveRange}
    />
  )
}
