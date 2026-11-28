/**
 * Command palette (⇧⌘P): one search field for every command, the files in
 * Recent and the pinned folders, and – after `#` – the open document's headings.
 */
import { basename, dirname, stem } from './paths'
import { folderName } from './workspace'

export interface PaletteItem {
  kind: 'command' | 'file' | 'heading'
  id: string
  label: string
  /** Right-aligned: a shortcut for commands, the folder for files. */
  hint?: string
  /** Extra search words (also German), not shown. */
  keywords?: string
  run: () => void
}

export interface PaletteSources {
  run(command: string): void
  files(): Promise<{ path: string; root?: string }[]>
  openFile(path: string): void
  headings(): { level: number; text: string; pos: number }[]
  goToHeading(h: { level: number; text: string; pos: number }): void
  pinnedFolders(): string[]
  openToday(dir: string): void
  focusEditor(): void
}

/** Every menu command, with the same shortcut as in the menu bar (src-tauri/src/lib.rs). */
const COMMANDS: [id: string, label: string, keys: string, keywords: string][] = [
  ['new', 'New Window', '⌘N', 'neu fenster dokument'],
  ['open', 'Open…', '⌘O', 'öffnen datei'],
  ['quick_open', 'Quick Open…', '⌥⌘P', 'datei suchen öffnen recent'],
  ['add_folder', 'Open Folder…', '⇧⌘O', 'ordner öffnen anheften pin'],
  ['today', 'Today’s Lecture', '⌘T', 'heute vorlesung datum vl'],
  ['save', 'Save', '⌘S', 'speichern'],
  ['save_as', 'Save As…', '⇧⌘S', 'speichern unter'],
  ['export_pdf', 'Export as PDF…', '⇧⌘E', 'pdf exportieren drucken print'],
  ['close', 'Close Window', '⌘W', 'schließen fenster'],
  ['settings', 'Settings…', '⌘,', 'einstellungen preferences optionen'],
  ['toggle_sidebar', 'Toggle Sidebar', '⇧⌘L', 'seitenleiste dateien ordner'],
  ['outline', 'Toggle Outline', '⇧⌘1', 'gliederung inhaltsverzeichnis überschriften'],
  ['toggle_source', 'Source Code Mode', '⌘/', 'quelltext markdown roh'],
  ['fold', 'Fold Section', '⌥⌘←', 'einklappen zuklappen abschnitt'],
  ['unfold', 'Unfold Section', '⌥⌘→', 'ausklappen aufklappen abschnitt'],
  ['fold_all', 'Fold All Sections', '', 'alle einklappen zuklappen'],
  ['unfold_all', 'Unfold All Sections', '', 'alle ausklappen aufklappen'],
  ['zoom_in', 'Zoom In', '⌘+', 'vergrößern größer'],
  ['zoom_out', 'Zoom Out', '⌘-', 'verkleinern kleiner'],
  ['zoom_reset', 'Actual Size', '⇧⌘0', 'originalgröße zoom zurücksetzen'],
  ['undo', 'Undo', '⌘Z', 'rückgängig'],
  ['redo', 'Redo', '⇧⌘Z', 'wiederholen'],
  ['find', 'Find…', '⌘F', 'suchen ersetzen im dokument'],
  ['paste_raw', 'Paste Unchanged', '⌥⌘V', 'original ohne textbereinigung einfügen'],
  ['h1', 'Heading 1', '⌘1', 'überschrift titel'],
  ['h2', 'Heading 2', '⌘2', 'überschrift'],
  ['h3', 'Heading 3', '⌘3', 'überschrift'],
  ['h4', 'Heading 4', '⌘4', 'überschrift'],
  ['h5', 'Heading 5', '⌘5', 'überschrift'],
  ['h6', 'Heading 6', '⌘6', 'überschrift'],
  ['paragraph', 'Paragraph', '⌘0', 'absatz text normal'],
  ['bold', 'Bold', '⌘B', 'fett'],
  ['italic', 'Italic', '⌘I', 'kursiv'],
  ['code', 'Inline Code', '⌘E', 'code'],
  ['strike', 'Strikethrough', '⇧⌘X', 'durchgestrichen'],
  ['highlight', 'Highlight', '⇧⌘H', 'hervorheben markieren'],
  ['link', 'Link', '⌘K', 'verknüpfung url'],
  ['math_inline', 'Inline Math', '⌃M', 'formel latex mathe'],
  ['math_block', 'Math Block', '⌥⌘B', 'formel latex mathe block'],
  ['quote', 'Quote', '⌥⌘Q', 'zitat'],
  ['ordered_list', 'Numbered List', '⌥⌘O', 'nummerierte liste'],
  ['bullet_list', 'Bulleted List', '⌥⌘U', 'aufzählung liste'],
  ['task_list', 'Task List', '⌥⌘X', 'aufgaben todo checkbox'],
  ['code_block', 'Code Block', '⌥⌘C', 'code block'],
  ['table', 'Table', '⌥⌘T', 'tabelle'],
  ['image', 'Insert Image…', '⇧⌘I', 'bild einfügen screenshot'],
  ['callout', 'Callout', '', 'hinweis note warning box'],
  ['mermaid', 'Diagram (Mermaid)', '', 'diagramm flowchart'],
  ['hr', 'Horizontal Line', '', 'trennlinie linie'],
  ['toc', 'Table of Contents', '', 'inhaltsverzeichnis toc'],
  ['front_matter', 'YAML Front Matter', '', 'metadaten yaml'],
]

const RECENT_KEY = 'mdl-palette-recent'

const isWordStart = (t: string, i: number) => i === 0 || /[\s\-_./(]/.test(t[i - 1])

/**
 * Fuzzy match: every query character in order. Word starts, consecutive runs
 * and an early start score higher. Returns the matched indexes, or null.
 */
function match(query: string, text: string): { score: number; hits: number[] } | null {
  if (!query) return { score: 0, hits: [] }
  const t = text.toLowerCase()
  const q = query.toLowerCase().replace(/\s+/g, '')
  const attempt = (preferWordStarts: boolean) => {
    const hits: number[] = []
    let from = 0
    for (const ch of q) {
      let i = t.indexOf(ch, from)
      if (i < 0) return null
      // Continue a run if possible, otherwise prefer the start of a word.
      if (preferWordStarts && !(hits.length && i === from)) {
        for (let j = i; j >= 0; j = t.indexOf(ch, j + 1)) {
          if (isWordStart(t, j)) { i = j; break }
        }
      }
      hits.push(i)
      from = i + 1
    }
    return hits
  }
  const hits = attempt(true) ?? attempt(false)
  if (!hits) return null
  let score = t.startsWith(q) ? 20 : 0
  hits.forEach((i, n) => {
    score += 1 + (isWordStart(t, i) ? 6 : 0) + (n > 0 && hits[n - 1] === i - 1 ? 4 : 0)
  })
  return { score: score - hits[0] * 0.2 - t.length * 0.02, hits }
}

function highlighted(text: string, hits: number[]) {
  const frag = document.createDocumentFragment()
  const set = new Set(hits)
  let run = ''
  let runHit = false
  const flush = () => {
    if (!run) return
    if (runHit) {
      const b = document.createElement('b')
      b.textContent = run
      frag.append(b)
    } else {
      frag.append(run)
    }
    run = ''
  }
  for (let i = 0; i < text.length; i++) {
    const hit = set.has(i)
    if (hit !== runHit) { flush(); runHit = hit }
    run += text[i]
  }
  flush()
  return frag
}

export function createPalette(sources: PaletteSources) {
  const overlay = document.createElement('div')
  overlay.className = 'palette-overlay'
  overlay.hidden = true
  overlay.innerHTML = `
    <div class="palette" role="dialog" aria-label="Command Palette">
      <input type="text" spellcheck="false" autocomplete="off" placeholder="Search commands and files…  (# for headings)">
      <div class="palette-list" role="listbox"></div>
      <div class="palette-foot"><span>↑↓ select</span><span>↩ open</span><span>esc close</span></div>
    </div>`
  document.body.append(overlay)
  const input = overlay.querySelector('input')!
  const list = overlay.querySelector<HTMLDivElement>('.palette-list')!
  const panel = overlay.querySelector('[role=dialog]')!

  let files: { path: string; root?: string }[] = []
  let shown: { item: PaletteItem; hits: number[] }[] = []
  let active = 0
  let restoreFocus: HTMLElement | null = null
  let mode: 'commands' | 'files' = 'commands'
  let loadVersion = 0
  let loading = false
  let failed = false

  const recentCommands = (): string[] => {
    try { return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') } catch { return [] }
  }
  const remember = (id: string) => {
    try { localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...recentCommands().filter((c) => c !== id)].slice(0, 6))) } catch { /* ignore */ }
  }

  function commandItems(): PaletteItem[] {
    const items: PaletteItem[] = COMMANDS.map(([id, label, keys, keywords]) => ({
      kind: 'command', id, label, hint: keys, keywords, run: () => sources.run(id),
    }))
    // "Today's lecture" for each pinned folder, so it works without a file open.
    for (const dir of sources.pinnedFolders()) {
      items.push({
        kind: 'command', id: `today:${dir}`, label: `Today’s Lecture in ${folderName(dir)}`,
        keywords: 'heute vorlesung datum vl', run: () => sources.openToday(dir),
      })
    }
    return items
  }

  function fileItems(): PaletteItem[] {
    const names = new Map<string, number>()
    const displayName = (path: string) => (mode === 'files' ? basename(path) : stem(basename(path))).normalize('NFC')
    for (const { path } of files) {
      const key = displayName(path).toLowerCase()
      names.set(key, (names.get(key) ?? 0) + 1)
    }
    return files.map(({ path, root }) => {
      const folder = dirname(path)
      const prefix = root?.endsWith('/') ? root : root ? `${root}/` : ''
      const label = displayName(path)
      const where = (names.get(label.toLowerCase()) ?? 0) > 1 ? folder
        : prefix && folder.startsWith(prefix) ? `${folderName(root!)}/${folder.slice(prefix.length)}` : folderName(folder)
      return { kind: 'file', id: path, label, hint: where, keywords: basename(path), run: () => sources.openFile(path) }
    })
  }

  function headingItems(): PaletteItem[] {
    return sources.headings().map((h) => ({
      kind: 'heading', id: `h:${h.pos}`, label: `${'  '.repeat(Math.max(0, h.level - 1))}${h.text || 'Untitled'}`.trimStart(),
      hint: `H${h.level}`, run: () => sources.goToHeading(h),
    }))
  }

  function search(query: string) {
    const q = query.trim().normalize('NFC')
    if (mode === 'files') {
      if (!q) return fileItems().slice(0, 60).map((item) => ({ item, hits: [], score: 0 }))
      const lower = q.toLowerCase()
      return fileItems().flatMap((item) => {
        const start = item.label.toLowerCase().indexOf(lower)
        return start < 0 ? [] : [{ item, hits: Array.from({ length: q.length }, (_, i) => start + i), score: start === 0 ? 1 : 0 }]
      }).sort((a, b) => b.score - a.score).slice(0, 60)
    }
    if (q.startsWith('#')) {
      const hq = q.slice(1).trim()
      return headingItems().flatMap((item) => {
        const m = match(hq, item.label)
        return m ? [{ item, hits: m.hits, score: m.score }] : []
      })
    }
    if (!q) {
      // Empty: recently used commands, then recently opened files.
      const cmds = commandItems()
      const recent = recentCommands().flatMap((id) => cmds.filter((c) => c.id === id))
      const rest = cmds.filter((c) => !recent.includes(c))
      return [...recent, ...fileItems().slice(0, 8), ...rest].map((item) => ({ item, hits: [], score: 0 }))
    }
    const results: { item: PaletteItem; hits: number[]; score: number }[] = []
    for (const item of [...commandItems(), ...fileItems()]) {
      const onLabel = match(q, item.label)
      // Extra words only match from a word start ("tab" → tabelle), not scattered letters.
      const lower = q.toLowerCase()
      const onWords = !onLabel && (item.keywords ?? '').toLowerCase().split(/\s+/).some((w) => w.startsWith(lower))
      const m = onLabel ?? (onWords ? { score: 8, hits: [] } : null)
      if (m) results.push({ item, hits: m.hits, score: m.score + (item.kind === 'command' ? 2 : 0) })
    }
    return results.sort((a, b) => b.score - a.score).slice(0, 60)
  }

  function render() {
    shown = search(input.value)
    active = Math.min(active, Math.max(0, shown.length - 1))
    if (!shown.length) {
      const message = document.createElement('div')
      message.className = 'palette-empty'
      message.setAttribute('role', 'status')
      message.textContent = loading ? 'Looking for files…' : failed ? 'Could not list files.'
        : mode === 'files' ? 'No matching files' : 'No matching commands or files'
      list.replaceChildren(message)
      return
    }
    list.replaceChildren(...shown.map(({ item, hits }, i) => {
      const row = document.createElement('div')
      row.className = `palette-item ${item.kind}${i === active ? ' active' : ''}`
      row.setAttribute('role', 'option')
      if (item.kind === 'file') row.title = item.id
      const icon = document.createElement('span')
      icon.className = 'palette-icon'
      icon.textContent = item.kind === 'file' ? '📄' : item.kind === 'heading' ? '#' : '›'
      const label = document.createElement('span')
      label.className = 'palette-label'
      label.append(highlighted(item.label, hits))
      const hint = document.createElement(item.kind === 'command' ? 'kbd' : 'span')
      hint.className = 'palette-hint'
      hint.textContent = item.hint ?? ''
      row.append(icon, label, hint)
      row.addEventListener('mousemove', () => { if (active !== i) { active = i; markActive() } })
      row.addEventListener('mousedown', (e) => { e.preventDefault(); choose(i) })
      return row
    }))
    markActive()
  }

  function markActive() {
    list.querySelectorAll('.palette-item').forEach((row, i) => {
      row.classList.toggle('active', i === active)
      row.setAttribute('aria-selected', String(i === active))
    })
    list.children[active]?.scrollIntoView({ block: 'nearest' })
  }

  function choose(i: number) {
    const picked = shown[i]?.item
    if (!picked) return
    close(false)
    if (picked.kind === 'command' && !picked.id.startsWith('today:')) remember(picked.id)
    picked.run()
    // Commands like "Toggle Sidebar" don't take the focus: give it back to the text.
    setTimeout(() => { if (document.activeElement === document.body) sources.focusEditor() })
  }

  function close(refocus = true) {
    if (overlay.hidden) return
    overlay.hidden = true
    if (!refocus) return
    if (restoreFocus && restoreFocus !== document.body && restoreFocus.isConnected && !overlay.contains(restoreFocus)) restoreFocus.focus()
    else sources.focusEditor()
  }

  async function open(next: 'commands' | 'files' = 'commands') {
    if (!overlay.hidden && next === mode) return close()
    if (overlay.hidden) restoreFocus = document.activeElement as HTMLElement | null
    const version = ++loadVersion
    mode = next
    panel.setAttribute('aria-label', mode === 'files' ? 'Quick Open' : 'Command Palette')
    input.placeholder = mode === 'files' ? 'Find a file…' : 'Search commands and files…  (# for headings)'
    overlay.hidden = false
    input.value = ''
    active = 0
    loading = true
    failed = false
    files = []
    render()
    input.focus()
    try {
      const entries = await sources.files()
      if (version === loadVersion) files = entries
    } catch {
      if (version === loadVersion) failed = true
    } finally {
      if (version === loadVersion) {
        loading = false
        if (!overlay.hidden) render()
      }
    }
  }

  input.addEventListener('input', () => { active = 0; render() })
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!shown.length) return
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length
      markActive()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      choose(active)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      close()
    }
  })
  overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) { e.preventDefault(); close() } })

  return { open, close }
}
