import assert from 'node:assert/strict'
import { test } from 'node:test'
import { COST, pageStarts } from '../src/pdf/breaks.ts'
import { DEFAULT_PDF_OPTIONS, pageGeometry, pdfOptions, setDefaultPaper } from '../src/pdf/options.ts'

/** Pieces of 10 px, one below the other; each entry is a cost or an object of overrides. */
const pieces = (...list) => list.map((entry, i) => ({
  top: i * 10, bottom: i * 10 + 10, open: 0, close: 0, cost: COST.free,
  ...(typeof entry === 'number' ? { cost: entry } : entry),
}))
const { free, lonely, heading, keep, never } = COST

test('fills pages from top to bottom', () => {
  assert.deepEqual(pageStarts([], 30), [])
  assert.deepEqual(pageStarts(pieces(free, free, free), 30), [0])
  assert.deepEqual(pageStarts(pieces(free, free, free, free, free, free, free), 30), [0, 3, 6])
})

test('moves a table that fits on a page to the next one, with its heading', () => {
  // text, text, heading, then a table of four rows
  assert.deepEqual(pageStarts(pieces(free, free, free, heading, never, keep, keep), 50), [0, 2])
})

test('splits a table that is larger than a page, but never right after its header', () => {
  const rows = [free, never, lonely, free, free, free, free, lonely]
  assert.deepEqual(pageStarts(pieces(...rows), 40), [0, 4])
  // Only the header and one row would fit below the text: start on a new page.
  assert.deepEqual(pageStarts(pieces(free, free, ...rows), 40), [0, 2, 6])
})

test('leaves room for a repeated table header', () => {
  const row = { open: 10 }
  assert.deepEqual(pageStarts(pieces(free, row, row, row, row, row, row), 40), [0, 4])
  assert.deepEqual(pageStarts(pieces(free, row, row, row, row, row, row, row), 40), [0, 4, 7])
})

test('leaves room for the bottom edge of a divided box', () => {
  const line = { close: 5 }
  assert.deepEqual(pageStarts(pieces(free, line, line, line), 30), [0, 2])
})

test('does not leave single lines behind', () => {
  // A paragraph of four lines after two other blocks.
  assert.deepEqual(pageStarts(pieces(free, free, free, lonely, free, lonely), 30), [0, 2, 4])
})

test('starts a page where it has to, and copes with pieces taller than a page', () => {
  assert.deepEqual(pageStarts(pieces(free, { force: true }, free), 100), [0, 1])
  const tall = [{ top: 0, bottom: 10 }, { top: 10, bottom: 200 }, { top: 200, bottom: 210 }]
    .map((piece) => ({ open: 0, close: 0, cost: free, ...piece }))
  assert.deepEqual(pageStarts(tall, 50), [0, 1, 2])
})

test('repairs options from the settings file', () => {
  assert.deepEqual(pdfOptions(undefined), DEFAULT_PDF_OPTIONS)
  const options = pdfOptions({ paper: 'toString', margins: 'wide', fontSize: 99, scale: 0, landscape: 'yes', keepTables: false })
  assert.equal(options.paper, DEFAULT_PDF_OPTIONS.paper)
  assert.equal(options.margins, 'wide')
  assert.equal(options.fontSize, 24)
  assert.equal(options.scale, 1)
  assert.equal(options.landscape, false)
  assert.equal(options.keepTables, false)
})

test('uses the system paper as the default', () => {
  setDefaultPaper([612, 792])
  assert.equal(pdfOptions({}).paper, 'letter')
  setDefaultPaper([842, 595])
  assert.equal(pdfOptions({}).paper, 'a4')
  setDefaultPaper([100, 100])
  setDefaultPaper(null)
  assert.equal(pdfOptions({}).paper, 'a4')
})

test('computes page sizes', () => {
  const a4 = pageGeometry(pdfOptions({ paper: 'a4', scale: 50 }))
  assert.equal(Math.round(a4.paper.width), 595)
  assert.equal(Math.round(a4.paper.height), 842)
  assert.deepEqual(a4.page, { width: 793, height: 1120 })
  assert.equal(a4.content.width, (793 - 2 * a4.margin) * 2)
  const landscape = pageGeometry(pdfOptions({ paper: 'a4', landscape: true }))
  assert.ok(landscape.page.width > landscape.page.height)
})
