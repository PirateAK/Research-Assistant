/**
 * Keep source boxes on one printed page each.
 *
 * PRINT_PAGE_WIDTH_MM and PRINT_PAGE_HEIGHT_MM match the A4 page and margins
 * in builder.css and style.css. A box that would cross the bottom edge is
 * moved up just enough to fit, and the printed paper ends at the lowest box.
 */
const PRINT_PAGE_WIDTH_MM = 182
const PRINT_PAGE_HEIGHT_MM = 265
const PAGE_CQW = (PRINT_PAGE_HEIGHT_MM / PRINT_PAGE_WIDTH_MM) * 100
const BOTTOM_SAFETY_CQW = 1

type SavedBox = {
  el: HTMLElement
  printTop: string
}

type SavedFlow = {
  el: HTMLElement
  printMinHeight: string
}

let savedBoxes: SavedBox[] = []
let savedFlows: SavedFlow[] = []

const printedPapers = (): HTMLElement[] => {
  const builderPrint = document.getElementById('builder-print')
  if (builderPrint) return [builderPrint]
  return [...document.querySelectorAll<HTMLElement>('.paper')].filter(
    (paper) => !paper.classList.contains('builder-paper') && !paper.closest('.no-print'),
  )
}

const restoreStyleVar = (el: HTMLElement, name: string, value: string) => {
  if (value) el.style.setProperty(name, value)
  else el.style.removeProperty(name)
}

export function restorePrintBoxes() {
  for (const { el, printTop } of savedBoxes) restoreStyleVar(el, '--print-top', printTop)
  for (const { el, printMinHeight } of savedFlows) {
    restoreStyleVar(el, '--print-min-height', printMinHeight)
  }
  savedBoxes = []
  savedFlows = []
}

export function preparePrintBoxes() {
  restorePrintBoxes()

  const papers = printedPapers()
  if (!papers.length) return

  const root = document.createElement('div')
  root.setAttribute('aria-hidden', 'true')
  root.style.cssText = [
    'position:absolute',
    'left:-10000px',
    'top:0',
    'visibility:hidden',
    'pointer-events:none',
    `width:${PRINT_PAGE_WIDTH_MM}mm`,
    'container-type:inline-size',
  ].join(';')
  // Match the printed URL after a source title link, so height is exact.
  const suffix = document.createElement('style')
  suffix.textContent = `a[href^='http']::after { content: ' (' attr(href) ')'; font-size: 10px; color: #777; word-break: break-all; }`
  root.appendChild(suffix)
  document.body.appendChild(root)
  const paperWidth = root.getBoundingClientRect().width || 1

  try {
    for (const paper of papers) {
    const flow = paper.querySelector<HTMLElement>('.paper-flow')
    const boxes = [...paper.querySelectorAll<HTMLElement>('.source-box')]
    if (!flow || !boxes.length) continue

    let maxBottom = 0
    for (const boxEl of boxes) {
      const clone = boxEl.cloneNode(true) as HTMLElement
      clone.querySelectorAll('.no-print').forEach((node) => node.remove())
      clone.classList.remove('dragging')
      clone.style.position = 'relative'
      clone.style.left = 'auto'
      clone.style.top = 'auto'
      clone.style.zIndex = 'auto'
      root.appendChild(clone)
      const heightCqw = (clone.getBoundingClientRect().height / paperWidth) * 100
      const y =
        parseFloat(boxEl.style.getPropertyValue('--box-y')) ||
        parseFloat(boxEl.style.top) ||
        0
      const page = Math.max(0, Math.floor(y / PAGE_CQW + 1e-6))
      const local = y - page * PAGE_CQW
      const maxLocal = PAGE_CQW - heightCqw - BOTTOM_SAFETY_CQW
      const clampedLocal =
        maxLocal >= 0 ? Math.max(0, Math.min(local, maxLocal)) : 0
      const top = page * PAGE_CQW + clampedLocal
      savedBoxes.push({ el: boxEl, printTop: boxEl.style.getPropertyValue('--print-top') })
      boxEl.style.setProperty('--print-top', `${top.toFixed(2)}cqw`)
      maxBottom = Math.max(maxBottom, top + heightCqw + 0.25)
    }
    savedFlows.push({ el: flow, printMinHeight: flow.style.getPropertyValue('--print-min-height') })
    flow.style.setProperty('--print-min-height', `${maxBottom.toFixed(2)}cqw`)
    }
  } finally {
    root.remove()
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeprint', preparePrintBoxes)
  window.addEventListener('afterprint', restorePrintBoxes)
}
