// Small DOM stand-in for rich text tests. Bun does not ship browser DOM globals,
// and the project does not use a DOM test library.

export class FakeNode {
  static readonly ELEMENT_NODE = 1
  static readonly TEXT_NODE = 3
  static readonly DOCUMENT_NODE = 9
  static readonly DOCUMENT_FRAGMENT_NODE = 11
  nodeType: number
  nodeName: string
  parentNode: FakeNode | null = null
  childNodes: FakeNode[] = []
  ownerDocument: FakeDocument

  constructor(nodeType: number, nodeName: string, ownerDocument: FakeDocument) {
    this.nodeType = nodeType
    this.nodeName = nodeName
    this.ownerDocument = ownerDocument
  }

  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null
  }

  get lastChild(): FakeNode | null {
    return this.childNodes[this.childNodes.length - 1] ?? null
  }

  get nextSibling(): FakeNode | null {
    const parent = this.parentNode
    if (!parent) return null
    return parent.childNodes[parent.childNodes.indexOf(this) + 1] ?? null
  }

  get previousSibling(): FakeNode | null {
    const parent = this.parentNode
    if (!parent) return null
    const index = parent.childNodes.indexOf(this)
    return index > 0 ? (parent.childNodes[index - 1] ?? null) : null
  }

  get parentElement(): FakeElement | null {
    return this.parentNode instanceof FakeElement ? this.parentNode : null
  }

  get isConnected(): boolean {
    let node: FakeNode | null = this
    while (node) {
      if (node === this.ownerDocument) return true
      node = node.parentNode
    }
    return false
  }

  get textContent(): string {
    if (this.nodeType === FakeNode.TEXT_NODE)
      return (this as unknown as FakeText).nodeValue
    return this.childNodes.map((child) => child.textContent).join('')
  }

  set textContent(value: string) {
    if (this.nodeType === FakeNode.TEXT_NODE) {
      ;(this as unknown as FakeText).nodeValue = value
      return
    }
    this.replaceChildren()
    if (value) this.appendChild(this.ownerDocument.createTextNode(value))
  }

  appendChild<T extends FakeNode>(node: T): T {
    this.insertBefore(node, null)
    return node
  }

  insertBefore<T extends FakeNode>(node: T, ref: FakeNode | null): T {
    if (node.nodeType === FakeNode.DOCUMENT_FRAGMENT_NODE) {
      for (const child of [...node.childNodes]) this.insertBefore(child, ref)
      return node
    }
    if (ref && ref.parentNode !== this)
      throw new Error('insertBefore: reference node is not a child')
    if (node.parentNode) node.parentNode.removeChild(node)
    node.parentNode = this
    const at = ref ? this.childNodes.indexOf(ref) : this.childNodes.length
    this.childNodes.splice(at, 0, node)
    return node
  }

  removeChild<T extends FakeNode>(node: T): T {
    const at = this.childNodes.indexOf(node)
    if (at === -1) throw new Error('removeChild: node is not a child')
    this.childNodes.splice(at, 1)
    node.parentNode = null
    return node
  }

  replaceChildren(...nodes: FakeNode[]) {
    for (const child of [...this.childNodes]) this.removeChild(child)
    for (const node of nodes) this.appendChild(node)
  }

  contains(node: FakeNode | null): boolean {
    let current: FakeNode | null = node
    while (current) {
      if (current === this) return true
      current = current.parentNode
    }
    return false
  }

  cloneNode(_deep = false): FakeNode {
    throw new Error('cloneNode is not implemented on this node')
  }

  remove() {
    this.parentNode?.removeChild(this)
  }

  after(...nodes: FakeNode[]) {
    const parent = this.parentNode
    if (!parent) return
    const ref = this.nextSibling
    for (const node of nodes) parent.insertBefore(node, ref)
  }

  focus() {}
}

export class FakeText extends FakeNode {
  nodeValue: string

  constructor(ownerDocument: FakeDocument, value: string) {
    super(FakeNode.TEXT_NODE, '#text', ownerDocument)
    this.nodeValue = value
  }

  cloneNode(_deep = false): FakeText {
    return new FakeText(this.ownerDocument, this.nodeValue)
  }
}

export class FakeElement extends FakeNode {
  tagName: string
  style: Record<string, string> = {}
  dataset: Record<string, string> = {}
  classList: {
    add: (...names: string[]) => void
    remove: (...names: string[]) => void
    contains: (name: string) => boolean
  }
  private classNameValue = ''

  constructor(tag: string, ownerDocument: FakeDocument) {
    super(FakeNode.ELEMENT_NODE, tag.toUpperCase(), ownerDocument)
    this.tagName = this.nodeName
    this.classList = {
      add: (...names) => {
        const classes = new Set(this.classNames())
        for (const name of names) if (name) classes.add(name)
        this.classNameValue = [...classes].join(' ')
      },
      remove: (...names) => {
        const classes = new Set(this.classNames())
        for (const name of names) classes.delete(name)
        this.classNameValue = [...classes].join(' ')
      },
      contains: (name) => this.classNames().includes(name),
    }
  }

  get className(): string {
    return this.classNameValue
  }

  set className(value: string) {
    this.classNameValue = value ?? ''
  }

  get children(): FakeElement[] {
    return this.childNodes.filter(
      (child): child is FakeElement => child.nodeType === FakeNode.ELEMENT_NODE,
    )
  }

  get childElementCount(): number {
    return this.children.length
  }

  private classNames(): string[] {
    return this.classNameValue.split(/\s+/).filter(Boolean)
  }

  cloneNode(deep = false): FakeElement {
    const clone = new FakeElement(this.tagName, this.ownerDocument)
    clone.className = this.className
    clone.style = { ...this.style }
    clone.dataset = { ...this.dataset }
    if (deep) for (const child of this.childNodes) clone.appendChild(child.cloneNode(true))
    return clone
  }
}

export class FakeDocumentFragment extends FakeNode {
  constructor(ownerDocument: FakeDocument) {
    super(FakeNode.DOCUMENT_FRAGMENT_NODE, '#document-fragment', ownerDocument)
  }

  cloneNode(deep = false): FakeDocumentFragment {
    const clone = new FakeDocumentFragment(this.ownerDocument)
    if (deep) for (const child of this.childNodes) clone.appendChild(child.cloneNode(true))
    return clone
  }
}

export class FakeSelection {
  private ranges: FakeRange[] = []

  constructor(_document: FakeDocument) {}

  get rangeCount(): number {
    return this.ranges.length
  }

  getRangeAt(index: number): FakeRange {
    const range = this.ranges[index]
    if (!range) throw new Error('getRangeAt: no range')
    return range
  }

  removeAllRanges() {
    this.ranges = []
  }

  addRange(range: FakeRange) {
    this.ranges = [range]
  }

  toString(): string {
    return this.ranges[0]?.toString() ?? ''
  }
}

function commonAncestor(a: FakeNode, b: FakeNode): FakeNode | null {
  const ancestors = new Set<FakeNode>()
  let node: FakeNode | null = a
  while (node) {
    ancestors.add(node)
    node = node.parentNode
  }
  node = b
  while (node) {
    if (ancestors.has(node)) return node
    node = node.parentNode
  }
  return null
}

export class FakeRange {
  startContainer: FakeNode
  startOffset: number
  endContainer: FakeNode
  endOffset: number

  constructor(private document: FakeDocument) {
    this.startContainer = document.body
    this.startOffset = 0
    this.endContainer = document.body
    this.endOffset = 0
  }

  get collapsed(): boolean {
    return this.startContainer === this.endContainer && this.startOffset === this.endOffset
  }

  setStart(node: FakeNode, offset: number) {
    this.startContainer = node
    this.startOffset = offset
  }

  setEnd(node: FakeNode, offset: number) {
    this.endContainer = node
    this.endOffset = offset
  }

  setStartAfter(node: FakeNode) {
    const parent = node.parentNode
    if (!parent) throw new Error('setStartAfter: detached node')
    this.startContainer = parent
    this.startOffset = parent.childNodes.indexOf(node) + 1
  }

  collapse(toStart = true) {
    if (toStart) {
      this.endContainer = this.startContainer
      this.endOffset = this.startOffset
    } else {
      this.startContainer = this.endContainer
      this.startOffset = this.endOffset
    }
  }

  selectNodeContents(node: FakeNode) {
    this.startContainer = node
    this.startOffset = 0
    this.endContainer = node
    this.endOffset = node.childNodes.length
  }

  cloneRange(): FakeRange {
    const range = new FakeRange(this.document)
    range.startContainer = this.startContainer
    range.startOffset = this.startOffset
    range.endContainer = this.endContainer
    range.endOffset = this.endOffset
    return range
  }

  toString(): string {
    if (this.collapsed) return ''
    if (this.startContainer === this.endContainer) {
      if (this.startContainer.nodeType === FakeNode.TEXT_NODE)
        return (this.startContainer as FakeText).nodeValue.slice(this.startOffset, this.endOffset)
      return this.startContainer.childNodes
        .slice(this.startOffset, this.endOffset)
        .map((child) => child.textContent)
        .join('')
    }
    return ''
  }

  insertNode(node: FakeNode) {
    const target = this.startContainer
    if (target.nodeType === FakeNode.TEXT_NODE) {
      const text = target as FakeText
      const parent = text.parentNode
      if (!parent) throw new Error('insertNode: detached text')
      const value = text.nodeValue
      text.nodeValue = value.slice(0, this.startOffset)
      let ref = text.nextSibling
      const after = value.slice(this.startOffset)
      if (after) {
        const right = text.ownerDocument.createTextNode(after)
        parent.insertBefore(right, ref)
        ref = right
      }
      if (node.nodeType === FakeNode.DOCUMENT_FRAGMENT_NODE) {
        for (const child of [...node.childNodes]) parent.insertBefore(child, ref)
      } else {
        parent.insertBefore(node, ref)
      }
      return
    }
    const ref = target.childNodes[this.startOffset] ?? null
    if (node.nodeType === FakeNode.DOCUMENT_FRAGMENT_NODE) {
      for (const child of [...node.childNodes]) target.insertBefore(child, ref)
    } else {
      target.insertBefore(node, ref)
    }
  }

  deleteContents() {
    if (this.collapsed) return
    const { startContainer, startOffset, endContainer, endOffset } = this
    if (startContainer === endContainer) {
      if (startContainer.nodeType === FakeNode.TEXT_NODE) {
        const text = startContainer as FakeText
        text.nodeValue =
          text.nodeValue.slice(0, startOffset) + text.nodeValue.slice(endOffset)
        this.endOffset = startOffset
        return
      }
      const removed = startContainer.childNodes.splice(startOffset, endOffset - startOffset)
      for (const node of removed) node.parentNode = null
      this.endContainer = startContainer
      this.endOffset = startOffset
      return
    }

    let startParent: FakeNode
    let startIndex: number
    if (startContainer.nodeType === FakeNode.TEXT_NODE) {
      const text = startContainer as FakeText
      const parent = text.parentNode
      if (!parent) throw new Error('deleteContents: detached start text')
      const value = text.nodeValue
      text.nodeValue = value.slice(0, startOffset)
      const suffix = value.slice(startOffset)
      startIndex = parent.childNodes.indexOf(text) + 1
      if (suffix) parent.insertBefore(text.ownerDocument.createTextNode(suffix), parent.childNodes[startIndex] ?? null)
      startParent = parent
    } else {
      startParent = startContainer
      startIndex = startOffset
    }

    let endParent: FakeNode
    let endIndex: number
    if (endContainer.nodeType === FakeNode.TEXT_NODE) {
      const text = endContainer as FakeText
      const parent = text.parentNode
      if (!parent) throw new Error('deleteContents: detached end text')
      text.nodeValue = text.nodeValue.slice(endOffset)
      endParent = parent
      endIndex = parent.childNodes.indexOf(text)
    } else {
      endParent = endContainer
      endIndex = endOffset
    }

    if (startParent === endParent) {
      const removed = startParent.childNodes.splice(
        startIndex,
        Math.max(0, endIndex - startIndex),
      )
      for (const node of removed) node.parentNode = null
    } else {
      const lca = commonAncestor(startParent, endParent)
      if (!lca) throw new Error('deleteContents: no common ancestor')

      let current: FakeNode = startParent
      let offset = startIndex
      while (current !== lca) {
        const removed = current.childNodes.splice(offset)
        for (const node of removed) node.parentNode = null
        const parent = current.parentNode
        if (!parent) throw new Error('deleteContents: detached branch')
        offset = parent.childNodes.indexOf(current) + 1
        current = parent
      }
      const startAtLca = offset

      current = endParent
      offset = endIndex
      while (current !== lca) {
        const removed = current.childNodes.splice(0, offset)
        for (const node of removed) node.parentNode = null
        const parent = current.parentNode
        if (!parent) throw new Error('deleteContents: detached branch')
        offset = parent.childNodes.indexOf(current)
        current = parent
      }
      const endAtLca = offset

      if (endAtLca > startAtLca) {
        const removed = lca.childNodes.splice(startAtLca, endAtLca - startAtLca)
        for (const node of removed) node.parentNode = null
      }
    }

    this.endContainer = this.startContainer
    this.endOffset = this.startOffset
    if (this.startContainer.nodeType === FakeNode.TEXT_NODE) {
      const max = (this.startContainer as FakeText).nodeValue.length
      this.startOffset = Math.min(this.startOffset, max)
      this.endOffset = this.startOffset
    }
  }

  extractContents(): FakeDocumentFragment {
    const fragment = this.document.createDocumentFragment()
    if (this.collapsed) return fragment
    const { startContainer, startOffset, endContainer, endOffset } = this
    if (startContainer === endContainer) {
      if (startContainer.nodeType === FakeNode.TEXT_NODE) {
        const text = startContainer as FakeText
        const value = text.nodeValue
        const selected = value.slice(startOffset, endOffset)
        text.nodeValue = value.slice(0, startOffset) + value.slice(endOffset)
        if (selected) fragment.appendChild(this.document.createTextNode(selected))
      } else {
        const moved = startContainer.childNodes.splice(startOffset, endOffset - startOffset)
        for (const node of moved) {
          node.parentNode = null
          fragment.appendChild(node)
        }
      }
      this.collapseAt(startContainer, startOffset)
      return fragment
    }

    if (startContainer.nodeType === FakeNode.TEXT_NODE) {
      const text = startContainer as FakeText
      const parent = text.parentNode
      if (parent && parent === endContainer && endOffset === endContainer.childNodes.length) {
        const value = text.nodeValue
        const suffix = value.slice(startOffset)
        text.nodeValue = value.slice(0, startOffset)
        if (suffix) fragment.appendChild(this.document.createTextNode(suffix))
        const index = parent.childNodes.indexOf(text)
        for (const node of parent.childNodes.slice(index + 1)) fragment.appendChild(node)
        this.collapseAt(text, startOffset)
        return fragment
      }
      if (parent) {
        const ancestors: FakeElement[] = []
        let current: FakeNode | null = parent
        while (current && current !== endContainer) {
          if (current instanceof FakeElement) ancestors.unshift(current)
          current = current.parentNode
        }
        if (current === endContainer) {
          const value = text.nodeValue
          const suffix = value.slice(startOffset)
          text.nodeValue = value.slice(0, startOffset)
          let wrapper: FakeElement | null = null
          let child: FakeNode = text
          for (let index = ancestors.length - 1; index >= 0; index -= 1) {
            const ancestor = ancestors[index]!
            const clone = this.document.createElement(ancestor.tagName.toLowerCase())
            clone.className = ancestor.className
            clone.style = { ...ancestor.style }
            clone.dataset = { ...ancestor.dataset }
            if (wrapper) {
              const at = ancestor.childNodes.indexOf(child)
              if (at >= 0)
                for (const sibling of ancestor.childNodes.slice(at + 1))
                  clone.appendChild(sibling)
              clone.insertBefore(wrapper, clone.firstChild)
            } else {
              if (suffix) clone.appendChild(this.document.createTextNode(suffix))
              const at = ancestor.childNodes.indexOf(child)
              if (at >= 0)
                for (const sibling of ancestor.childNodes.slice(at + 1))
                  clone.appendChild(sibling)
            }
            wrapper = clone
            child = ancestor
          }
          if (wrapper) {
            const at = endContainer.childNodes.indexOf(child)
            if (at >= 0)
              for (const sibling of endContainer.childNodes.slice(at + 1))
                fragment.appendChild(sibling)
            fragment.insertBefore(wrapper, fragment.firstChild)
          }
          this.collapseAt(text, startOffset)
          return fragment
        }
      }
    }
    throw new Error('FakeRange.extractContents: unsupported range shape')
  }

  private collapseAt(container: FakeNode, offset: number) {
    this.startContainer = container
    this.startOffset = offset
    this.endContainer = container
    this.endOffset = offset
  }
}

export class FakeDocument extends FakeNode {
  body: FakeElement
  selection: FakeSelection

  constructor() {
    super(FakeNode.DOCUMENT_NODE, '#document', null as unknown as FakeDocument)
    this.ownerDocument = this
    this.body = new FakeElement('body', this)
    this.body.parentNode = this
    this.childNodes = [this.body]
    this.selection = new FakeSelection(this)
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(tag, this)
  }

  createTextNode(text: string): FakeText {
    return new FakeText(this, text)
  }

  createDocumentFragment(): FakeDocumentFragment {
    return new FakeDocumentFragment(this)
  }

  createRange(): FakeRange {
    return new FakeRange(this)
  }

  getSelection(): FakeSelection {
    return this.selection
  }
}
