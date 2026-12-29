/**
 * Lays the document out on pages. The browser's own pagination cuts through
 * table borders and can't repeat header rows, so the document is measured once,
 * cut where `pageStarts` says, and each page becomes an element of its own.
 * Those pages are both the preview and what gets printed.
 */
import { renderMermaid } from '../extensions/code'
import { renderMath } from '../extensions/math'
import { COST, pageStarts, type Piece } from './breaks'
import { pageGeometry, type PdfOptions } from './options'

// ---------------------------------------------------------------------------
// A clean copy of the document
// ---------------------------------------------------------------------------

/** Editor controls and formula sources. */
const CHROME = '.md-hint, .code-lang, .math-src, .math-label, .fold-toggle, .fold-badge, .ProseMirror-separator, .ProseMirror-gapcursor'
const STATES = ['editing', 'is-folded', 'fold-hidden', 'is-empty', 'find-hit', 'selectedCell', 'ProseMirror-selectednode']

/** Copies the editor's content without its controls, with everything drawn and loaded. */
export async function copyDocument(editor: HTMLElement): Promise<HTMLElement> {
  const copy = document.createElement('div')
  copy.className = 'ProseMirror'
  copy.append(...editor.cloneNode(true).childNodes)
  for (const el of copy.querySelectorAll(CHROME)) el.remove()
  for (const state of STATES) for (const el of copy.querySelectorAll(`.${state}`)) el.classList.remove(state)

  // Diagrams are drawn again: always in light colors, and with ids of their own
  // because a hidden original can't lend its arrowheads to the copy.
  for (const block of copy.querySelectorAll<HTMLElement>('.code-block')) {
    const preview = block.querySelector<HTMLElement>('.code-preview')!
    const text = block.querySelector('pre')!.textContent ?? ''
    if (block.dataset.language === 'mermaid') await renderMermaid(preview, text, false)
    else if (block.dataset.language === 'math') renderMath(preview, text, true)
  }

  const loaded = Promise.all([...copy.querySelectorAll('img')].map(async (img) => {
    await img.decode().catch(() => {})
    // Later copies keep their size even before they have loaded.
    if (!img.naturalWidth) return
    if (!img.hasAttribute('width') && !img.hasAttribute('height')) img.width = img.naturalWidth
    if (!img.style.aspectRatio) img.style.aspectRatio = `${img.naturalWidth} / ${img.naturalHeight}`
  }))
  await Promise.race([loaded, new Promise((resolve) => setTimeout(resolve, 5000))])
  return copy
}

// ---------------------------------------------------------------------------
// Measuring
// ---------------------------------------------------------------------------

/** An element that may continue on the next page, and the height it adds there. */
interface Box { el: HTMLElement; open: number; close: number }

/** Where to cut: before a node, or before the line of `block` that starts at `y`. */
type Cut = { before: Node } | { block: HTMLElement; y: number }
/** The same as a place in the document. */
type Point = { before: Node } | { text: Text; offset: number }

interface MeasuredPiece extends Piece { cut: Cut; boxes: Box[] }

const HEADING = /^H[1-6]$/
const TEXT_BLOCK = /^(P|H[1-6]|PRE)$/
/** Never divided, neither between pages nor (inside a line of text) between lines. */
const WHOLE = '.math-block, .math-inline, .katex, .code-preview, .html-preview-inline, img, svg, hr, input'

/** The only range for measuring: the browser updates every range there is on each change to the document. */
const probe = document.createRange()

const isVisible = (el: Element) => el.getClientRects().length > 0

function isTextBlock(el: HTMLElement) {
  if (TEXT_BLOCK.test(el.tagName)) return !el.classList.contains('toc')
  return el.childNodes.length > 0 && [...el.children].every((child) => /^(inline|none|contents)/.test(getComputedStyle(child).display))
}

function boxOf(el: HTMLElement): Box {
  const style = getComputedStyle(el)
  return {
    el,
    open: parseFloat(style.paddingTop) + parseFloat(style.borderTopWidth),
    close: parseFloat(style.paddingBottom) + parseFloat(style.borderBottomWidth),
  }
}

/** The text nodes and undividable elements of a paragraph, in reading order. */
function* leaves(node: Node): Generator<Text | Element> {
  for (const child of node.childNodes) {
    if (child instanceof Text) yield child
    else if (child instanceof Element) {
      if (child.matches(WHOLE)) yield child
      else yield* leaves(child)
    }
  }
}

function rects(leaf: Text | Element, from = 0): DOMRect[] {
  if (leaf instanceof Element) return isVisible(leaf) ? [leaf.getBoundingClientRect()] : []
  probe.setStart(leaf, from)
  probe.setEnd(leaf, leaf.length)
  return [...probe.getClientRects()].filter((r) => r.height > 0)
}

const isBelow = (rect: DOMRect, y: number) => (rect.top + rect.bottom) / 2 > y

function linesOf(el: HTMLElement) {
  const lines: { top: number; bottom: number }[] = []
  for (const leaf of leaves(el)) {
    for (const rect of rects(leaf)) {
      const line = lines[lines.length - 1]
      if (!line || isBelow(rect, line.bottom)) lines.push({ top: rect.top, bottom: rect.bottom })
      else {
        line.top = Math.min(line.top, rect.top)
        line.bottom = Math.max(line.bottom, rect.bottom)
      }
    }
  }
  // Text is lower than its line: lines meet halfway between their texts.
  for (let i = 1; i < lines.length; i++) lines[i].top = lines[i - 1].bottom = (lines[i - 1].bottom + lines[i].top) / 2
  return lines
}

/** The rows at the top of a table that name its columns. */
function headerRows(table: HTMLTableElement): HTMLTableRowElement[] {
  if (table.tHead?.rows.length) return [...table.tHead.rows]
  const first = table.rows[0]
  return table.rows.length > 1 && [...first.cells].every((cell) => cell.tagName === 'TH') ? [first] : []
}

const heightOf = (rows: Element[]) =>
  rows.length ? rows[rows.length - 1].getBoundingClientRect().bottom - rows[0].getBoundingClientRect().top : 0

/** The header rows to show again on every page; none if they would fill it. */
function repeatedRows(table: HTMLTableElement, height: number, options: PdfOptions) {
  const rows = options.repeatHeaders ? headerRows(table) : []
  return heightOf(rows) < height * 0.4 ? rows : []
}

/** Lists everything in `flow` that can't be divided, from top to bottom. */
function measure(flow: HTMLElement, height: number, options: PdfOptions): MeasuredPiece[] {
  const pieces: MeasuredPiece[] = []
  const boxes: Box[] = []
  const add = (rect: { top: number; bottom: number }, cost: number, cut: Cut) =>
    pieces.push({ top: rect.top, bottom: rect.bottom, cost, cut, boxes: [...boxes], open: 0, close: 0 })

  /** `cost` is for starting a page with `el`; `from` is the top of the headings it belongs to. */
  function visit(el: HTMLElement, cost: number, from: number) {
    if (!isVisible(el)) return
    const rect = el.getBoundingClientRect()
    const first = pieces.length
    let keep = false
    if (el instanceof HTMLTableElement) {
      keep = options.keepTables
      visitRows(el)
    } else if (!el.matches(WHOLE)) {
      boxes.push(boxOf(el))
      if (isTextBlock(el)) {
        keep = HEADING.test(el.tagName) || (el.tagName === 'PRE' ? options.keepCode : !options.splitParagraphs)
        const lines = linesOf(el)
        lines.forEach((line, i) => add(line, i === 1 || i === lines.length - 1 ? COST.lonely : COST.free, { block: el, y: line.top }))
      } else {
        keep = el.matches('.code-block') && options.keepCode
        visitChildren(el, cost, from)
      }
      boxes.pop()
    }
    if (pieces.length === first) add(rect, cost, { before: el })

    // The element's own edges belong to its first and last piece.
    const last = pieces[pieces.length - 1]
    pieces[first].top = Math.min(pieces[first].top, rect.top)
    pieces[first].cost = cost
    pieces[first].cut = { before: el }
    last.bottom = Math.max(last.bottom, rect.bottom)
    if (keep && rect.bottom - from <= height) {
      for (let i = first + 1; i < pieces.length; i++) pieces[i].cost = Math.max(pieces[i].cost, COST.keep)
    }
  }

  function visitChildren(parent: HTMLElement, cost: number, from: number) {
    let headings: number | null = null
    let isFirst = true
    for (const child of parent.childNodes) {
      if (child instanceof Text && child.data.trim()) {
        probe.selectNode(child)
        add(probe.getBoundingClientRect(), isFirst ? cost : COST.free, { before: child })
      } else if (child instanceof HTMLElement || child instanceof SVGElement) {
        if (!isVisible(child)) continue
        const top = child.getBoundingClientRect().top
        const count = pieces.length
        visit(child as HTMLElement, isFirst ? cost : headings === null ? COST.free : COST.heading, headings ?? (isFirst ? from : top))
        if (options.chapterPages && child.tagName === 'H1' && parent === flow && count) pieces[count].force = true
        headings = HEADING.test(child.tagName) ? headings ?? top : null
      } else continue
      isFirst = false
    }
  }

  function visitRows(table: HTMLTableElement) {
    const rows = [...table.rows]
    const header = headerRows(table).length
    boxes.push({ el: table, open: heightOf(repeatedRows(table, height, options)) || 1, close: 1 })
    let merged = 0
    rows.forEach((row, i) => {
      const cost = i > 0 && (i <= header || i < merged) ? COST.never
        : i === header + 1 || i === rows.length - 1 ? COST.lonely : COST.free
      add(row.getBoundingClientRect(), cost, { before: row })
      for (const cell of row.cells) merged = Math.max(merged, i + cell.rowSpan)
    })
    boxes.pop()
  }

  visitChildren(flow, COST.free, 0)
  for (let i = 1; i < pieces.length; i++) {
    for (const box of sharedBoxes(pieces, i)) {
      pieces[i].open += box.open
      pieces[i].close += box.close
    }
  }
  return pieces
}

/** The elements that a page break before piece `i` would divide, from the outside in. */
function sharedBoxes(pieces: MeasuredPiece[], i: number): Box[] {
  const before = pieces[i - 1].boxes
  return pieces[i].boxes.filter((box, depth) => box.el === before[depth]?.el)
}

// ---------------------------------------------------------------------------
// Cutting
// ---------------------------------------------------------------------------

/** The place in the text where the line at `y` starts. */
function lineStart(block: HTMLElement, y: number): Point | null {
  for (const leaf of leaves(block)) {
    const all = rects(leaf)
    if (!all.length || !isBelow(all[all.length - 1], y)) continue
    let offset = 0
    if (leaf instanceof Text) {
      // The first character with nothing but later lines after it.
      let end = leaf.length - 1
      while (offset < end) {
        const middle = (offset + end) >> 1
        const next = rects(leaf, middle)[0]
        if (!next || isBelow(next, y)) end = middle
        else offset = middle + 1
      }
      // A space at a line break would indent the next page.
      if (block.tagName !== 'PRE') while (offset < leaf.length - 1 && /\s/.test(leaf.data[offset])) offset++
    }
    if (offset) return { text: leaf as Text, offset }
    // Cut around formatting that starts here, or an empty shell of it would stay behind.
    let node: Node = leaf
    while (!node.previousSibling && node.parentNode !== block) node = node.parentNode!
    return { before: node }
  }
  return null
}

/** Fixes the column widths, which would otherwise follow each part's own content. */
function freezeColumns(table: HTMLTableElement) {
  const row = [...table.rows].find((r) => [...r.cells].every((cell) => cell.colSpan === 1 && cell.rowSpan === 1))
  if (!row || table.style.tableLayout === 'fixed') return
  const columns = document.createElement('colgroup')
  for (const cell of row.cells) {
    const column = document.createElement('col')
    column.style.width = `${cell.getBoundingClientRect().width}px`
    columns.append(column)
  }
  table.style.width = `${table.getBoundingClientRect().width}px`
  table.style.tableLayout = 'fixed'
  table.querySelector(':scope > colgroup')?.remove()
  table.prepend(columns)
}

/** Divides the content of `flow` into parts of at most `height`. */
function split(flow: HTMLElement, height: number, options: PdfOptions): DocumentFragment[] {
  const pieces = measure(flow, height, options)
  // Everything is looked up before anything moves.
  const cuts = pageStarts(pieces, height).slice(1).flatMap((i) => {
    const { cut } = pieces[i]
    const divided = sharedBoxes(pieces, i).map(({ el }) => ({
      el,
      header: el instanceof HTMLTableElement ? repeatedRows(el, height, options).map((row) => row.cloneNode(true)) : [],
    }))
    const point = 'before' in cut ? cut : lineStart(cut.block, cut.y)
    return point ? [{ divided, point }] : []
  })
  for (const { divided } of cuts) for (const { el } of divided) if (el instanceof HTMLTableElement) freezeColumns(el)

  // From the end, so that the earlier cuts stay valid.
  const parts: DocumentFragment[] = []
  const range = document.createRange()
  for (const { divided, point } of cuts.reverse()) {
    if ('before' in point) range.setStartBefore(point.before)
    else range.setStart(point.text, point.offset)
    range.setEnd(flow, flow.childNodes.length)
    // `extractContents` copies the elements it cuts through; those copies continue the originals.
    const continued = new Map<Element, HTMLElement>()
    const ancestors: Element[] = []
    for (let node: Node | null = range.startContainer; node && node !== flow; node = node.parentNode) {
      if (node instanceof HTMLElement) ancestors.unshift(node)
    }
    const part = range.extractContents()
    let copy = part.firstElementChild
    for (const el of ancestors) {
      if (!(copy instanceof HTMLElement)) break
      continued.set(el, copy)
      copy.classList.add('pdf-continued')
      copy = copy.firstElementChild
    }
    for (const [el, copy] of continued) {
      if (!(el instanceof HTMLOListElement) || !(copy instanceof HTMLOListElement)) continue
      const items = [...el.children].filter((child) => child.tagName === 'LI').length
      copy.start = el.start + items - (copy.firstElementChild?.classList.contains('pdf-continued') ? 1 : 0)
    }
    for (const { el, header } of divided) {
      const table = continued.get(el)
      if (!(table instanceof HTMLTableElement)) continue
      const columns = el.querySelector(':scope > colgroup')
      if (header.length) {
        const head = document.createElement('thead')
        head.append(...header)
        table.prepend(head)
      }
      if (columns && !table.querySelector(':scope > colgroup')) table.prepend(columns.cloneNode(true))
    }
    parts.unshift(part)
  }
  const first = document.createDocumentFragment()
  first.append(...flow.childNodes)
  parts.unshift(first)
  return parts
}

// ---------------------------------------------------------------------------
// Things that are too large for a page
// ---------------------------------------------------------------------------

/** Shrinks what is wider or taller than a page, instead of cutting it off. */
function fitToPage(flow: HTMLElement, width: number, height: number) {
  const shrink = (el: HTMLElement, ratio: number, min = 0) => {
    const size = Math.max(min, (parseFloat(el.style.fontSize) || 1) * ratio)
    el.style.fontSize = `${size}em`
    return size > min
  }
  for (const el of flow.querySelectorAll<HTMLElement | SVGElement>('img, svg')) {
    if (el.closest('.katex')) continue
    const limit = height * (el.closest('table') ? 0.7 : 0.95)
    const rect = el.getBoundingClientRect()
    if (rect.height <= limit) continue
    el.style.width = `${rect.width * limit / rect.height}px`
    el.style.height = `${limit}px`
  }
  for (const table of flow.querySelectorAll('table')) {
    const room = Math.min(width, table.parentElement!.clientWidth || width)
    // Padding and borders don't shrink in proportion, so approach the width in steps.
    for (let i = 0; i < 4 && table.offsetWidth > room + 1; i++) {
      if (shrink(table, room / table.offsetWidth, 0.6)) continue
      table.classList.add('pdf-tight')
      break
    }
  }
  for (const math of flow.querySelectorAll<HTMLElement>('.math-render, .code-preview')) {
    if (math.querySelector(':scope > svg')) continue
    const block = math.closest('.math-block, .code-block')
    if (block) {
      if (math.scrollWidth > math.clientWidth + 1) shrink(math, math.clientWidth / math.scrollWidth)
      const tall = math.getBoundingClientRect().height
      if (tall > height * 0.95) shrink(math, height * 0.95 / tall)
    } else {
      const widest = Math.max(0, ...[...math.querySelectorAll('.base')].map((base) => base.getBoundingClientRect().width))
      if (widest > width) shrink(math, width / widest)
    }
  }
}

/** Divides table rows that are taller than a page into several rows. */
function splitTallRows(flow: HTMLElement, height: number, options: PdfOptions) {
  for (const table of flow.querySelectorAll('table')) {
    const header = headerRows(table)
    const room = height - heightOf(repeatedRows(table, height, options)) - 2
    const tall = [...table.rows].slice(header.length).filter((row) =>
      row.getBoundingClientRect().height > room && [...row.cells].every((cell) => cell.rowSpan === 1))
    if (!tall.length) continue
    freezeColumns(table)
    for (const row of tall) {
      // Smaller parts than necessary, so the first one can still use the rest of a page.
      const cells = [...row.cells].map((cell) => split(cell, room / 4, { ...options, splitParagraphs: true, keepCode: false }))
      const rows = Array.from({ length: Math.max(...cells.map((parts) => parts.length)) }, (_, i) => {
        const part = row.cloneNode(false) as HTMLTableRowElement
        part.append(...[...row.cells].map((cell, x) => {
          const copy = cell.cloneNode(false) as HTMLElement
          if (cells[x][i]) copy.append(cells[x][i])
          return copy
        }))
        part.classList.toggle('pdf-row-continued', i > 0)
        return part
      })
      rows.slice(0, -1).forEach((part) => part.classList.add('pdf-row-continues'))
      row.replaceWith(...rows)
    }
  }
}

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

function createPage(options: PdfOptions) {
  const { page, margin, scale, content, fontSize } = pageGeometry(options)
  const el = document.createElement('section')
  el.className = 'pdf-page'
  el.style.cssText = `width: ${page.width}px; height: ${page.height}px; padding: ${margin}px; --pdf-margin: ${margin}px`
  const body = document.createElement('div')
  body.className = 'pdf-content milkdown'
  body.style.cssText = `width: ${content.width}px; height: ${content.height}px; font-size: ${fontSize}px; transform: scale(${scale})`
  const flow = document.createElement('div')
  flow.className = 'ProseMirror'
  body.append(flow)
  el.append(body)
  return { el, body, flow }
}

/**
 * Lays out a copy made by `copyDocument` (which stays as it is) on pages.
 * `host` briefly holds the pages while they are measured. With a dialog open it
 * should be the dialog: WebKit is several times slower in the inert page behind it.
 */
export function layOutPages(source: HTMLElement, options: PdfOptions, host: HTMLElement): HTMLElement[] {
  const { content } = pageGeometry(options)
  const bench = document.createElement('div')
  bench.className = 'pdf-bench'
  const draft = createPage(options)
  draft.body.style.height = 'auto'
  draft.body.style.transform = 'none'
  draft.flow.append(...source.cloneNode(true).childNodes)
  bench.append(draft.el)
  host.append(bench)
  try {
    fitToPage(draft.flow, content.width, content.height)
    splitTallRows(draft.flow, content.height, options)
    const parts = split(draft.flow, content.height, options)
    return parts.map((part, i) => {
      const { el, flow } = createPage(options)
      flow.append(part)
      // Space above the first block is for separating it from the one before.
      for (let block = flow.firstElementChild; block && !block.matches(WHOLE); block = block.firstElementChild) {
        block.classList.add('pdf-first')
        if (TEXT_BLOCK.test(block.tagName) || block.tagName === 'TABLE') break
      }
      if (options.pageNumbers) {
        const number = document.createElement('div')
        number.className = 'pdf-number'
        number.textContent = `${i + 1} / ${parts.length}`
        el.append(number)
      }
      return el
    })
  } finally {
    probe.selectNodeContents(document.head) // lets go of the draft
    bench.remove()
  }
}
