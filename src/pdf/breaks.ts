/** Decides where pages end. Works on measured heights only, so it runs without a browser. */

/** How bad it is to start a page with a piece. The lowest cost on a page wins. */
export const COST = {
  free: 0,
  /** Leaves a single line or table row behind, or moves only one to the next page. */
  lonely: 1,
  /** Separates a heading from the text below it. */
  heading: 2,
  /** Splits something that should stay in one piece. */
  keep: 3,
  /** Separates a table's header from its rows, or cuts through merged cells. */
  never: 4,
} as const

/** Something that can't be divided: a line of text, a table row, an image, … */
export interface Piece {
  top: number
  bottom: number
  /** One of `COST`. */
  cost: number
  /** Always starts a new page. */
  force?: boolean
  /** Extra height at the top of a page that starts here, e.g. a repeated table header. */
  open: number
  /** Extra height at the bottom of a page that ends right before this piece. */
  close: number
}

/** The index of each page's first piece. */
export function pageStarts(pieces: Piece[], height: number): number[] {
  if (!pieces.length) return []
  const starts = [0]
  let start = 0
  let bottom = pieces[0].bottom
  const startPage = (i: number) => {
    starts.push(i)
    start = i
    bottom = pieces[i].bottom
  }
  for (let i = 1; i < pieces.length; i++) {
    const piece = pieces[i]
    if (piece.force) {
      startPage(i)
      continue
    }
    bottom = Math.max(bottom, piece.bottom)
    const open = start ? pieces[start].open : 0
    const close = pieces[i + 1]?.close ?? 0
    if (open + bottom - pieces[start].top + close <= height) continue
    // Too tall: end the page at the best place so far, as far down as possible.
    let best = i
    for (let j = i - 1; j > start; j--) if (pieces[j].cost < pieces[best].cost) best = j
    startPage(best)
    i = best
  }
  return starts
}
