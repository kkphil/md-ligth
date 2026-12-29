/** What can be chosen in the PDF export dialog, and the page sizes that follow from it. */

/** CSS pixels and points per millimeter. */
const PX = 96 / 25.4
const PT = 72 / 25.4

export const PAPERS = {
  a4: { label: 'A4', width: 210, height: 297 },
  a5: { label: 'A5', width: 148, height: 210 },
  letter: { label: 'US Letter', width: 215.9, height: 279.4 },
  legal: { label: 'US Legal', width: 215.9, height: 355.6 },
} as const

/** Page margins in millimeters. */
export const MARGINS = {
  minimal: { label: 'Extra narrow', size: 7 },
  narrow: { label: 'Narrow', size: 12.7 },
  normal: { label: 'Normal', size: 20 },
  wide: { label: 'Wide', size: 32 },
} as const

export const FONT_SIZE = { min: 6, max: 24, step: 0.5 }
export const SCALE = { min: 1, max: 100, step: 1 }

export interface PdfOptions {
  paper: keyof typeof PAPERS
  landscape: boolean
  margins: keyof typeof MARGINS
  /** Body text, in points. */
  fontSize: number
  /** Size of everything on the page (text, images, spacing), in percent. */
  scale: number
  /** Move a table to the next page instead of splitting it, unless it is larger than a page. */
  keepTables: boolean
  /** Show the header row again where a table continues on the next page. */
  repeatHeaders: boolean
  /** Paragraphs may continue on the next page. */
  splitParagraphs: boolean
  keepCode: boolean
  /** Every level 1 heading starts a new page. */
  chapterPages: boolean
  pageNumbers: boolean
}

export const DEFAULT_PDF_OPTIONS: PdfOptions = {
  paper: /-(US|CA|MX)\b/i.test(globalThis.navigator?.language ?? '') ? 'letter' : 'a4',
  landscape: false,
  margins: 'normal',
  fontSize: 11,
  scale: 100,
  keepTables: true,
  repeatHeaders: true,
  splitParagraphs: true,
  keepCode: true,
  chapterPages: false,
  pageNumbers: false,
}

/** Makes the system's paper (in points) the default, if it is one of `PAPERS`. */
export function setDefaultPaper(size: [number, number] | null) {
  if (!size) return
  const [short, long] = [...size].sort((a, b) => a - b).map((points) => points / PT)
  const match = Object.entries(PAPERS).find(([, paper]) => Math.abs(paper.width - short) < 2 && Math.abs(paper.height - long) < 2)
  if (match) DEFAULT_PDF_OPTIONS.paper = match[0] as PdfOptions['paper']
}

const within = (value: unknown, { min, max, step }: typeof FONT_SIZE, fallback: number) => {
  const n = typeof value === 'number' ? value : NaN
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n / step) * step)) : fallback
}

/** Fills gaps and drops invalid values, e.g. from an older or edited settings file. */
export function pdfOptions(raw: unknown): PdfOptions {
  const given = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const out = { ...DEFAULT_PDF_OPTIONS }
  if (Object.hasOwn(PAPERS, String(given.paper))) out.paper = given.paper as PdfOptions['paper']
  if (Object.hasOwn(MARGINS, String(given.margins))) out.margins = given.margins as PdfOptions['margins']
  out.fontSize = within(given.fontSize, FONT_SIZE, out.fontSize)
  out.scale = within(given.scale, SCALE, out.scale)
  for (const key of ['landscape', 'keepTables', 'repeatHeaders', 'splitParagraphs', 'keepCode', 'chapterPages', 'pageNumbers'] as const) {
    if (typeof given[key] === 'boolean') out[key] = given[key]
  }
  return out
}

export function pageGeometry(options: PdfOptions) {
  const { width: short, height: long } = PAPERS[options.paper]
  const [width, height] = options.landscape ? [long, short] : [short, long]
  // Whole pixels, and slightly shorter than the paper: a page that is a fraction
  // of a pixel too tall would spill onto an extra, empty one.
  const page = { width: Math.floor(width * PX), height: Math.floor(height * PX) - 2 }
  const margin = Math.round(MARGINS[options.margins].size * PX)
  const scale = options.scale / 100
  return {
    /** The paper in points, for the printing system. */
    paper: { width: width * PT, height: height * PT },
    /** One page in CSS pixels. */
    page,
    margin,
    scale,
    /** Space for the text before scaling: at 50 %, twice as much fits in each direction. */
    content: { width: (page.width - 2 * margin) / scale, height: (page.height - 2 * margin) / scale },
    fontSize: options.fontSize * 96 / 72,
  }
}
