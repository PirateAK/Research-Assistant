/// <reference types="bun" />
import { beforeAll, describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  FakeDocument,
  FakeElement,
  FakeNode,
  FakeRange,
  FakeText,
} from './fakeDom'
import { builtinTemplates } from '../src/shared/templates'
import { emptyDocument } from '../src/shared/document'
import type { Report } from '../src/shared/types'
import { decodeRichText, encodeRichText } from '../src/shared/richText'
import { DocumentView } from '../src/client/builder/DocumentView'

let Rich: typeof import('../src/client/builder/RichField')

beforeAll(async () => {
  const globals = globalThis as unknown as Record<string, unknown>
  globals.Node = FakeNode
  globals.Element = FakeElement
  globals.HTMLElement = FakeElement
  Rich = await import('../src/client/builder/RichField')
})

function setup(value: string) {
  const doc = new FakeDocument()
  const root = doc.createElement('div')
  doc.body.appendChild(root)
  Rich.renderRichInto(root as unknown as HTMLElement, value)
  return { doc, root, dom: root as unknown as HTMLElement }
}

function textNodes(root: FakeNode): FakeText[] {
  const out: FakeText[] = []
  const walk = (node: FakeNode) => {
    if (node instanceof FakeText) out.push(node)
    else for (const child of node.childNodes) walk(child)
  }
  walk(root)
  return out
}

function rangeBetween(
  doc: FakeDocument,
  startContainer: FakeNode,
  startOffset: number,
  endContainer: FakeNode,
  endOffset: number,
): FakeRange {
  const range = doc.createRange()
  range.setStart(startContainer, startOffset)
  range.setEnd(endContainer, endOffset)
  return range
}

describe('rich text saved markup', () => {
  test('keeps markup for inline styles, headings, bullets and numbered lines', () => {
    const value = [
      'Plain <b>bold</b> <i>italic</i> <u>under</u> <b><i><u>all</u></i></b>',
      '## Heading',
      '- First',
      '- Second',
      '1. One',
      '2. Two',
    ].join('\n')
    const { root, dom } = setup(value)
    expect(Rich.serializeRich(dom)).toBe(value)
    expect(root.children).toHaveLength(6)
  })

  test('escapes literal angle brackets and decodes them for reading', () => {
    expect(encodeRichText('<b>note</b>')).toBe('&lt;b&gt;note&lt;/b&gt;')
    expect(decodeRichText('&lt;b&gt;note&lt;/b&gt;')).toBe('<b>note</b>')
  })

  test('print and share show pasted tags as literal text and real markup as styles', () => {
    const template = builtinTemplates.find((entry) => entry.id === 'research')!
    const doc = emptyDocument(template, 'Title')
    doc.values.question = 'Compare &lt;b&gt;note&lt;/b&gt; with <b>bold</b>.'
    const report = { name: 'Report', blocks: [] } as unknown as Report
    const html = renderToStaticMarkup(createElement(DocumentView, { report, template, doc }))
    expect(html).toContain('Compare &lt;b&gt;note&lt;/b&gt; with <strong>bold</strong>.')
    expect(html).not.toContain('<b>note</b>')
    expect(html).not.toContain('<strong>note</strong>')
  })
})

describe('rich text paste and cite replacement', () => {
  test('replaces a multi-line selection across lines and joins the remaining text', () => {
    for (const inserted of ['X', '[1]']) {
      const { doc, root, dom } = setup('AAA\nBBB')
      const [first, second] = textNodes(root)
      const range = rangeBetween(doc, first!, 1, second!, 2)
      Rich.insertRichText(dom, range as unknown as Range, inserted)
      expect(root.children).toHaveLength(1)
      expect(Rich.serializeRich(dom)).toBe(`A${inserted}B`)
    }
  })

  test('keeps the words after the caret on the last pasted line', () => {
    const { doc, root, dom } = setup('Hello world')
    const [text] = textNodes(root)
    const range = rangeBetween(doc, text!, 6, text!, 6)
    Rich.insertRichText(dom, range as unknown as Range, 'one\ntwo')
    expect(root.children).toHaveLength(2)
    expect(Rich.serializeRich(dom)).toBe('Hello one\ntwoworld')
  })

  test('replaces selected words with multiple pasted lines', () => {
    const { doc, root, dom } = setup('Hello bad world')
    const [text] = textNodes(root)
    const range = rangeBetween(doc, text!, 6, text!, 9)
    Rich.insertRichText(dom, range as unknown as Range, 'one\ntwo')
    expect(Rich.serializeRich(dom)).toBe('Hello one\ntwo world')
  })

  test('replaces across three lines and keeps styles before and after', () => {
    const { doc, root, dom } = setup('<b>AAA</b>\nBBB\n<i>CCC</i>')
    const [first] = textNodes(root)
    const all = textNodes(root)
    const last = all[all.length - 1]!
    const range = rangeBetween(doc, first!, 1, last!, 1)
    Rich.insertRichText(dom, range as unknown as Range, '1\n2')
    expect(Rich.serializeRich(dom)).toBe('<b>A1</b>\n2<i>CC</i>')
  })

  test('keeps the bullet style on every line made by a multi-line paste', () => {
    const { doc, root, dom } = setup('- First')
    const [text] = textNodes(root)
    const range = rangeBetween(doc, text!, 5, text!, 5)
    Rich.insertRichText(dom, range as unknown as Range, 'one\ntwo')
    expect(root.children).toHaveLength(2)
    expect(root.children.every((line) => line.classList.contains('rf-bullet'))).toBe(true)
    expect(Rich.serializeRich(dom)).toBe('- Firstone\n- two')
  })
})

describe('rich text pasted literal tags', () => {
  test('stays literal in the field, saved value and rendered value', () => {
    const { doc, root, dom } = setup('')
    Rich.insertRichText(dom, null, '<b>note</b>')
    expect(root.textContent).toBe('<b>note</b>')
    expect(root.childNodes[0]!.childNodes.some((node) => node.nodeName !== '#text')).toBe(false)
    const saved = Rich.serializeRich(dom)
    expect(saved).toBe('&lt;b&gt;note&lt;/b&gt;')
    expect(decodeRichText(saved)).toBe('<b>note</b>')

    const again = setup(saved)
    expect(again.root.textContent).toBe('<b>note</b>')
    expect(again.root.childNodes[0]!.childNodes.some((node) => node.nodeName !== '#text')).toBe(false)
    expect(Rich.serializeRich(again.dom)).toBe(saved)
  })
})

describe('rich text spaces on blank lines', () => {
  test('keeps a spaces-only line when saving and editing nearby text', () => {
    const { doc, root, dom } = setup('One\n   \nThree')
    expect(Rich.serializeRich(dom)).toBe('One\n   \nThree')

    const third = textNodes(root)[2]!
    const range = rangeBetween(doc, third, 5, third, 5)
    Rich.insertRichText(dom, range as unknown as Range, '!')
    expect(Rich.serializeRich(dom)).toBe('One\n   \nThree!')
  })
})

describe('rich text heading soft breaks', () => {
  test('saves a heading soft break as two headings', () => {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const heading = doc.createElement('div')
    heading.className = 'rf-line rf-heading'
    heading.appendChild(doc.createTextNode('Head\nSecond'))
    root.appendChild(heading)
    expect(Rich.serializeRich(root as unknown as HTMLElement)).toBe('## Head\n## Second')
  })

  test('treats a br inside a heading as a soft break that keeps the heading style', () => {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const heading = doc.createElement('div')
    heading.className = 'rf-line rf-heading'
    heading.appendChild(doc.createTextNode('Head'))
    heading.appendChild(doc.createElement('br'))
    heading.appendChild(doc.createTextNode('Second'))
    root.appendChild(heading)
    expect(Rich.serializeRich(root as unknown as HTMLElement)).toBe('## Head\n## Second')
  })

  test('keeps list markers on the first line of a soft break', () => {
    const doc = new FakeDocument()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const bullet = doc.createElement('div')
    bullet.className = 'rf-line rf-bullet'
    bullet.appendChild(doc.createTextNode('First\nSecond'))
    root.appendChild(bullet)
    expect(Rich.serializeRich(root as unknown as HTMLElement)).toBe('- First\nSecond')
  })
})
