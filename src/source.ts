/** Helpers for source mode, where the document is edited as plain Markdown in a <textarea>. */
import type { BlockCommand, InlineCommand } from './editor'
import { tableCellText } from './clipboard'

/** Replaces a range through execCommand so the change lands on the native undo stack. */
export function replace(el: HTMLTextAreaElement | HTMLInputElement, start: number, end: number, text: string, selStart?: number, selEnd?: number) {
  el.focus()
  el.setSelectionRange(start, end)
  // `delete` without a selection would remove the character before the caret.
  const ok = text === '' ? start === end || document.execCommand('delete') : document.execCommand('insertText', false, text)
  if (!ok) {
    el.setRangeText(text, start, end, 'end')
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }
  if (selStart !== undefined) el.setSelectionRange(selStart, selEnd ?? selStart)
}

function lineBounds(value: string, from: number, to = from) {
  const start = value.lastIndexOf('\n', from - 1) + 1
  let end = value.indexOf('\n', to)
  if (end === -1) end = value.length
  return { start, end }
}

/** Takes a document's lines in order and tells for each whether it belongs to a fenced code block. */
export function fenceTracker() {
  let fence = ''
  return (line: string): boolean => {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (!fence) {
      fence = marker?.[1] ?? ''
      return !!fence
    }
    if (marker?.[1].startsWith(fence) && !marker[2].trim()) fence = ''
    return true
  }
}

export function inFencedCode(el: HTMLTextAreaElement): boolean {
  const { start } = lineBounds(el.value, el.selectionStart)
  if (!start) return false
  const isCode = fenceTracker()
  for (const line of el.value.slice(0, start - 1).split('\n')) isCode(line)
  return isCode('')
}

export function autosize(el: HTMLTextAreaElement) {
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight}px`
}

/** Rough plain text of a Markdown document, for the word count. */
export function plainText(md: string) {
  return md
    .replace(/^```.*$/gm, '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/gm, '')
    .replace(/[*_~`|]/g, ' ')
}

const INLINE_MARKERS: Record<Exclude<InlineCommand, 'link'>, string> = { bold: '**', italic: '*', code: '`', strike: '~~', highlight: '==', math_inline: '$' }

export function inline(el: HTMLTextAreaElement, cmd: InlineCommand) {
  const { selectionStart: s, selectionEnd: e, value } = el
  const selected = value.slice(s, e)
  if (cmd === 'link') {
    const text = `[${selected || 'link'}](url)`
    const urlAt = s + text.length - 4
    return replace(el, s, e, text, urlAt, urlAt + 3)
  }
  const marker = INLINE_MARKERS[cmd]
  const n = marker.length
  // Already wrapped (markers just outside the selection)? Unwrap.
  let wrapped = value.slice(s - n, s) === marker && value.slice(e, e + n) === marker
  if (cmd === 'italic') {
    // The stars of `**bold**` are not italic markers: only an odd number of them includes one.
    const before = /\**$/.exec(value.slice(0, s))![0].length
    const after = /^\**/.exec(value.slice(e))![0].length
    wrapped = before % 2 === 1 && after % 2 === 1
  }
  if (wrapped) {
    replace(el, s - n, e + n, selected, s - n, e - n)
  } else {
    replace(el, s, e, `${marker}${selected}${marker}`, s + n, e + n)
  }
}

/** An empty GFM table: `cols` columns, `rows` rows including the header row. */
function tableMarkdown(cols: number, rows: number) {
  const line = (cell: string) => `|${Array(cols).fill(cell).join('|')}|`
  return [line('     '), line(' --- '), ...Array(Math.max(1, rows - 1)).fill(line('     '))].join('\n')
}

/** Inserts a `cols` × `rows` table on its own lines. */
export function table(el: HTMLTextAreaElement, cols: number, rows: number) {
  const { selectionStart: s, value } = el
  const { start, end } = lineBounds(value, s)
  const text = tableMarkdown(cols, rows)
  if (value.slice(start, end).trim() === '') return replace(el, start, end, text, start + 2)
  const insert = `\n\n${text}\n`
  replace(el, end, end, insert, end + 4)
}

function markdownCells(line: string): { values: string[]; cuts: number[] } | null {
  if (/^\s{4}|^\s*[>]/.test(line)) return null
  const pipes: number[] = []
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\') i++
    else if (line[i] === '|') pipes.push(i)
  }
  if (!pipes.length) return null
  const leading = !line.slice(0, pipes[0]).trim()
  const trailing = pipes[pipes.length - 1] >= line.trimEnd().length - 1
  if (pipes.length === 1 && leading && trailing) return null
  const start = leading ? pipes.shift()! + 1 : 0
  const end = trailing ? pipes.pop()! : line.length
  const values = [start - 1, ...pipes].map((from, i) => line.slice(from + 1, pipes[i] ?? end).trim())
  return { values, cuts: pipes }
}

function markdownGrid(rows: string[][], widths: string[], indent = '') {
  const line = (cells: string[]) => `${indent}| ${widths.map((_, i) => cells[i] ?? '').join(' | ')} |`
  const [head, ...body] = rows
  return [line(head), line(widths), ...(body.length ? body : [[]]).map(line)].join('\n')
}

export function pasteTable(el: HTMLTextAreaElement, cells: string[][]) {
  const values = cells.map((row) => row.map((cell) => tableCellText(cell).replace(/[\\\x60*_\[\]<>|~$]/g, '\\$&')))
  const { value, selectionStart } = el
  const before = value.slice(0, selectionStart)
  const current = before.split('\n').length - 1
  const lines = value.split('\n')
  const row = markdownCells(lines[current])
  if (row) {
    for (let separator = Math.min(current + 1, lines.length - 1); separator > 0; separator--) {
      const delimiter = markdownCells(lines[separator])
      if (!delimiter) {
        if (separator > current) continue
        break
      }
      if (!delimiter.values.every((part) => /^:?-+:?$/.test(part))) continue
      const header = markdownCells(lines[separator - 1])
      if (!header || header.values.length !== delimiter.values.length) continue
      const grid = [header.values]
      let end = separator + 1
      for (; end < lines.length; end++) {
        const body = markdownCells(lines[end])
        if (!body) break
        grid.push(body.values)
      }
      if (current >= end) break
      const anchorRow = current < separator ? 0 : Math.max(1, current - separator)
      const offset = selectionStart - before.lastIndexOf('\n') - 1
      const column = row.cuts.filter((cut) => cut < offset).length
      const width = Math.max(delimiter.values.length, column + values[0].length)
      while (delimiter.values.length < width) delimiter.values.push('---')
      values.forEach((cells, i) => {
        const y = anchorRow + i
        grid[y] ??= []
        cells.forEach((cell, x) => { grid[y][column + x] = cell })
      })
      const start = lines.slice(0, separator - 1).reduce((length, line) => length + line.length + 1, 0)
      const finish = lines.slice(separator - 1, end).join('\n').length + start
      return replace(el, start, finish, markdownGrid(grid, delimiter.values, lines[separator - 1].match(/^ */)?.[0]))
    }
  }
  const widths = values[0].map(() => '---')
  const { start, end } = lineBounds(value, selectionStart, el.selectionEnd)
  const table = markdownGrid(values, widths)
  if (value.slice(start, end).trim()) return replace(el, end, end, `\n\n${table}\n`)
  const prefix = start > 1 && value[start - 2] !== '\n' ? '\n' : ''
  const suffix = end < value.length && value[end + 1] !== '\n' ? '\n' : ''
  replace(el, start, end, `${prefix}${table}${suffix}`)
}

const BLOCK_PREFIX = /^(\s{0,3})(#{1,6}\s+|>\s?|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)?/

export function block(el: HTMLTextAreaElement, cmd: BlockCommand) {
  const { selectionStart: s, selectionEnd: e, value } = el
  const { start, end } = lineBounds(value, s, e)
  const lines = value.slice(start, end).split('\n')

  // Uses the current line if it is blank, otherwise starts a new block below it.
  const insertBlock = (text: string) => {
    if (lines.join('').trim() === '') return replace(el, start, end, text, start + text.length)
    const insert = `\n\n${text}\n`
    replace(el, end, end, insert, end + insert.length)
  }

  switch (cmd) {
    case 'hr': return insertBlock('---')
    case 'table': return insertBlock(tableMarkdown(3, 3))
    case 'math_block': return insertBlock('$$\n\n$$')
    case 'toc': return insertBlock('[TOC]')
    case 'callout': return insertBlock('> [!NOTE]\n> ')
    case 'mermaid': return insertBlock('```mermaid\ngraph TD\n  A --> B\n```')
    case 'front_matter': {
      if (value.startsWith('---\n')) return el.setSelectionRange(4, 4)
      return replace(el, 0, 0, '---\ntitle: \n---\n\n', 11)
    }
    case 'code_block': {
      const body = value.slice(start, end)
      const text = `\`\`\`\n${body}\n\`\`\``
      return replace(el, start, end, text, start + 4, start + 4 + body.length)
    }
  }

  const heading = /^h([1-6])$/.exec(cmd)
  const prefixFor = (line: string, i: number) => {
    const current = BLOCK_PREFIX.exec(line)?.[2] ?? ''
    if (heading) {
      const want = `${'#'.repeat(Number(heading[1]))} `
      return current.trim() === want.trim() ? '' : want // same level again toggles off
    }
    switch (cmd) {
      case 'quote': return current.startsWith('>') ? '' : '> '
      case 'bullet_list': return /^[-*+]/.test(current) ? '' : '- '
      case 'task_list': return /\[[ xX]\]/.test(current) ? '' : '- [ ] '
      case 'ordered_list': return /^\d/.test(current) ? '' : `${i + 1}. `
      default: return '' // paragraph
    }
  }

  const out = lines.map((line, i) => line.replace(BLOCK_PREFIX, (_m, indent: string) => indent + prefixFor(line, i)))
  const text = out.join('\n')
  replace(el, start, end, text, start + text.length)
}

const LIST_ITEM = /^(\s*)([-*+]|(\d+)([.)]))(\s+)(\[[ xX]\]\s+)?/

export function handleKey(el: HTMLTextAreaElement, e: KeyboardEvent) {
  if (e.isComposing) return
  const { selectionStart: s, selectionEnd: end, value } = el

  if (e.key === 'Tab' && !e.metaKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault()
    const { start, end: last } = lineBounds(value, s, end)
    if (e.shiftKey && s !== end) {
      const text = value.slice(start, last).replace(/^(?:\t| {1,4})/gm, '')
      if (text.length < last - start) replace(el, start, last, text, start, start + text.length)
    } else if (e.shiftKey) {
      const strip = /^(\t| {1,4})/.exec(value.slice(start))?.[0].length ?? 0
      if (strip) replace(el, start, start + strip, '', Math.max(start, s - strip))
    } else if (s === end) {
      replace(el, s, s, '\t', s + 1)
    } else {
      const text = value.slice(start, last).replace(/^/gm, '\t')
      replace(el, start, last, text, start, start + text.length)
    }
    return
  }

  // Continue lists on Enter; Enter on an empty item ends the list.
  if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && s === end) {
    const { start, end: lineEnd } = lineBounds(value, s)
    const line = value.slice(start, lineEnd)
    const m = LIST_ITEM.exec(line)
    if (!m || s - start < m[0].length) return
    e.preventDefault()
    if (line.trim() === m[0].trim()) {
      replace(el, start, lineEnd, '', start)
      return
    }
    const [, indent, bullet, num, delim, space, task] = m
    const marker = num ? `${Number(num) + 1}${delim}` : bullet
    const insert = `\n${indent}${marker}${space}${task ? '[ ] ' : ''}`
    replace(el, s, s, insert, s + insert.length)
  }
}
