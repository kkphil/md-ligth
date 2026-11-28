/** Parses rectangular tab-separated data, including quoted spreadsheet cells. */
export function spreadsheetRows(text: string, explicit = false): string[][] | null {
  text = text.replace(/\r\n?/g, '\n')
  if (!explicit && !text.includes('\t')) return null
  const rows: string[][] = [[]]
  let cell = ''
  let quoted = false
  let atStart = true
  const addCell = () => {
    rows[rows.length - 1].push(cell)
    cell = ''
    atStart = true
  }
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') { cell += '"'; i++ }
      else if (char === '"') quoted = false
      else cell += char
    } else if (char === '"' && atStart) {
      quoted = true
      atStart = false
    } else if (char === '\t' || char === '\n') {
      addCell()
      if (char === '\n') rows.push([])
    } else {
      cell += char
      atStart = false
    }
  }
  if (quoted) return null
  if (atStart && text.endsWith('\n')) rows.pop()
  else addCell()
  const width = rows[0]?.length ?? 0
  return (explicit ? width > 0 : width > 1) && rows.every((row) => row.length === width) ? rows : null
}

export function readClipboardTable(data: DataTransfer | null): string[][] | null {
  if (!data) return null
  const html = data.getData('text/html')
  if (/\bdata-pm-slice=/i.test(html)) return null
  if (/<table\b/i.test(html)) {
    // The template keeps pasted resources inert while we extract just the cells.
    const template = document.createElement('template')
    template.innerHTML = html
    const tables = template.content.querySelectorAll('table')
    if (tables.length === 1) {
      const table = tables[0]
      table.remove()
      template.content.querySelectorAll('script, style').forEach((node) => node.remove())
      if (!template.content.textContent?.trim()) {
        const rows = Array.from(table.rows, () => [] as string[])
        Array.from(table.rows).forEach((row, y) => {
          let col = 0
          for (const cell of row.cells) {
            while (rows[y][col] !== undefined) col++
            cell.querySelectorAll('br').forEach((br) => br.replaceWith('\n'))
            rows[y][col] = cell.textContent?.trim() ?? ''
            const height = Math.min(cell.rowSpan || rows.length, rows.length - y)
            for (let dy = 0; dy < height; dy++) for (let dx = 0; dx < cell.colSpan; dx++) {
              rows[y + dy][col + dx] ??= ''
            }
            col += cell.colSpan
          }
        })
        const width = rows.reduce((max, row) => Math.max(max, row.length), 0)
        if (width) return rows.map((row) => Array.from({ length: width }, (_, col) => row[col] ?? ''))
      }
    }
  }
  const tsv = data.getData('text/tab-separated-values')
  return tsv ? spreadsheetRows(tsv, true) : spreadsheetRows(data.getData('text/plain'))
}

/** Markdown table cells are one line. */
export function tableCellText(value: string): string {
  return value.replace(/\r\n?|\n/g, ' ')
}

const structuredLine = /^(?:\s*$|\s{4}| {0,3}(?:#{1,6}\s|>|\||[-*+•]\s|\d+[.)]\s|`{3,}|~{3,}|-{3,}$)|.*(?:\t| {2}$|\\$|[;{}]$))/u

/** Rejoins probable word and line wraps in pasted prose, preserving paragraph boundaries. */
export function cleanWrappedText(text: string): string {
  const lines = text.split(/\r\n?|\n/)
  if (lines.length < 2 || lines.some((line) => /^ {0,3}(?:`{3,}|~{3,})/.test(line))) return text
  const cleaned = [lines[0]]
  let changed = false
  for (let i = 1; i < lines.length; i++) {
    const previous = lines[i - 1]
    const line = lines[i]
    if (structuredLine.test(previous) || structuredLine.test(line) || !/^\p{L}/u.test(line.trimStart())) {
      cleaned.push(line)
      continue
    }
    const tail = previous.trimEnd()
    const head = line.trimStart()
    const words = tail.match(/\p{L}+/gu)?.length ?? 0
    const wordBreak = /\p{L}[\p{L}\p{M}]*[-\u00ad]$/u.test(tail)
    if (!wordBreak && words < 2) {
      cleaned.push(line)
      continue
    }
    const last = cleaned.length - 1
    cleaned[last] = cleaned[last].trimEnd()
    if (wordBreak) {
      if (tail.endsWith('\u00ad') || /^\p{Ll}/u.test(head)) cleaned[last] = cleaned[last].slice(0, -1)
      cleaned[last] += head
    } else {
      cleaned[last] += ` ${head}`
    }
    changed = true
  }
  return changed ? cleaned.join('\n') : text
}

export function cleanedClipboardProse(data: DataTransfer | null): string | null {
  if (!data || data.files.length || data.getData('text/html') || data.getData('vscode-editor-data')) return null
  const original = data.getData('text/plain')
  const cleaned = cleanWrappedText(original)
  return cleaned === original ? null : cleaned
}
