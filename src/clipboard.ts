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
