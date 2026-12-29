/**
 * Collapsible sidebar: recently opened files, the folders the user pinned
 * (with their Markdown files and subfolders, and a "+" to start a new file
 * there), plus an outline of the open document.
 */
import { dirname, stem } from './paths'
import { type DirEntry, folderName, todaysLecture, workspace } from './workspace'
import { lectureNaming, type LectureSettings } from './lectures'
import { applyPathColor, type PathColor } from './path-colors'

export interface Heading { level: number; text: string; pos: number }

export interface SidebarHooks {
  currentPath(): string | null
  fileColor(path: string): PathColor | null
  folderColor(path: string): PathColor | null
  onChooseFolderColor(path: string, anchor: HTMLButtonElement): void
  open(path: string): void
  trash?(path: string): Promise<void>
  lectureSettings(): LectureSettings
  headings(): Heading[]
  goToHeading(h: Heading): void
  onLayoutChange(): void
}

type Tab = 'files' | 'outline'
const STATE_KEY = 'mdl-sidebar'
const NEW_FILE_NAME = 'Untitled'
const icons = {
  folder: '<svg viewBox="0 0 16 14" width="15" height="13"><path d="M1 3a1.5 1.5 0 0 1 1.5-1.5h3.2l1.6 1.6h6.2A1.5 1.5 0 0 1 15 4.6v7A1.5 1.5 0 0 1 13.5 13h-11A1.5 1.5 0 0 1 1 11.5z" fill="currentColor"/></svg>',
  file: '<svg viewBox="0 0 14 16" width="12" height="14"><path d="M2.5 1h6L12 4.5V15h-9.5z" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M8.5 1v3.5H12" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>',
  chevron: '<svg viewBox="0 0 10 10" width="9" height="9"><path d="M3.5 2l3 3-3 3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  today: '<svg viewBox="0 0 14 14" width="13" height="13"><rect x="1.5" y="2.5" width="11" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M1.5 5.5h11M4.5 1v3M9.5 1v3" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/><rect x="4" y="7.5" width="2.5" height="2.5" rx=".6" fill="currentColor"/></svg>',
}

interface Persisted { tab: Tab | null; width: number; expanded: string[] }

function loadState(): Persisted {
  try {
    const s = JSON.parse(localStorage.getItem(STATE_KEY) ?? 'null')
    if (s && typeof s === 'object') return { tab: s.tab ?? null, width: s.width || 260, expanded: Array.isArray(s.expanded) ? s.expanded : [] }
  } catch { /* ignore */ }
  return { tab: null, width: 260, expanded: [] }
}

export function createSidebar(el: HTMLElement, hooks: SidebarHooks) {
  const state = loadState()
  const expanded = new Set(state.expanded)
  const listings = new Map<string, DirEntry[]>()
  let folders: string[] = []
  let recent: string[] = []
  let creatingIn: string | null = null
  /** The name typed so far, so a re-render doesn't lose it. */
  let draftName = ''
  let rendering = false

  el.innerHTML = `
    <div class="sb-tabs">
      <button type="button" data-tab="files">Files</button>
      <button type="button" data-tab="outline">Outline</button>
    </div>
    <div class="sb-panel sb-files"><div class="sb-tree"></div></div>
    <div class="sb-panel sb-outline"></div>
    <div class="sb-resizer" title="Drag to resize"></div>`
  const tree = el.querySelector<HTMLDivElement>('.sb-tree')!
  const outline = el.querySelector<HTMLDivElement>('.sb-outline')!
  const fileMenu = document.createElement('div')
  fileMenu.className = 'popup sb-file-menu'
  fileMenu.hidden = true
  fileMenu.setAttribute('role', 'menu')
  fileMenu.setAttribute('aria-label', 'File actions')
  const trashButton = document.createElement('button')
  trashButton.type = 'button'
  trashButton.textContent = 'Move to Trash…'
  trashButton.setAttribute('role', 'menuitem')
  fileMenu.append(trashButton)
  document.body.append(fileMenu)
  let menuFile: { path: string; row: HTMLElement } | null = null

  function closeFileMenu(restoreFocus = false) {
    fileMenu.hidden = true
    if (restoreFocus) menuFile?.row.focus({ preventScroll: true })
    menuFile = null
  }

  function bindFileMenu(row: HTMLElement, path: string) {
    if (!hooks.trash) return
    row.tabIndex = 0
    row.setAttribute('aria-haspopup', 'menu')
    row.addEventListener('keydown', (e) => {
      if (e.target !== row || e.key !== 'Enter') return
      e.preventDefault()
      hooks.open(path)
    })
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      menuFile = { path, row }
      fileMenu.hidden = false
      const rect = row.getBoundingClientRect()
      const x = e.clientX || rect.left + 8
      const y = e.clientY || rect.bottom
      fileMenu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - fileMenu.offsetWidth - 4))}px`
      fileMenu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - fileMenu.offsetHeight - 4))}px`
      trashButton.focus({ preventScroll: true })
    })
  }

  trashButton.addEventListener('click', () => {
    const path = menuFile?.path
    closeFileMenu(true)
    if (path) void hooks.trash?.(path)
  })
  fileMenu.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return
    e.preventDefault()
    closeFileMenu(true)
  })
  document.addEventListener('pointerdown', (e) => {
    if (!fileMenu.contains(e.target as Node)) closeFileMenu()
  })
  el.addEventListener('scroll', () => closeFileMenu(), true)
  window.addEventListener('blur', () => closeFileMenu())

  const save = () => {
    try { localStorage.setItem(STATE_KEY, JSON.stringify({ tab: state.tab, width: state.width, expanded: [...expanded] })) } catch { /* ignore */ }
  }

  function applyLayout() {
    el.hidden = !state.tab
    el.style.width = `${state.width}px`
    el.dataset.tab = state.tab ?? ''
    el.querySelectorAll<HTMLButtonElement>('.sb-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === state.tab))
    if (state.tab === 'outline') renderOutline()
    hooks.onLayoutChange()
  }

  // ------------------------------------------------------------ folders

  async function load(dir: string) {
    try {
      listings.set(dir, await workspace.listDir(dir))
    } catch {
      listings.set(dir, [])
    }
  }

  function row(depth: number, cls: string, html: string) {
    const r = document.createElement('div')
    r.className = `sb-row ${cls}`
    r.style.paddingLeft = `${8 + depth * 14}px`
    r.innerHTML = html
    return r
  }

  function renderDir(dir: string, depth: number, top: boolean): HTMLElement[] {
    const open = expanded.has(dir)
    const current = hooks.currentPath()
    const head = row(depth, `sb-folder${open ? ' open' : ''}${top ? ' top' : ''}`,
      `<span class="sb-chevron">${icons.chevron}</span><button type="button" class="sb-icon sb-folder-color" data-act="color" aria-label="Folder color" aria-controls="color-picker" aria-expanded="false" title="Folder color">${icons.folder}</button><span class="sb-name"></span>
       <span class="sb-actions"><button type="button" data-act="today" title="Today’s lecture">${icons.today}</button><button type="button" data-act="new" title="New file in this folder">+</button>${top ? '<button type="button" data-act="remove" title="Remove from sidebar (the folder stays on disk)">×</button>' : ''}</span>`)
    head.dataset.colorFolder = dir
    const colorButton = head.querySelector<HTMLButtonElement>('.sb-folder-color')!
    colorButton.setAttribute('aria-label', `Color for folder ${folderName(dir)}`)
    try {
      const { filename } = lectureNaming(hooks.lectureSettings(), folderName(dir))
      head.querySelector<HTMLButtonElement>('[data-act=today]')!.title = `Today’s lecture (${filename})`
    } catch { /* The action displays a naming error if used. */ }
    head.querySelector('.sb-name')!.textContent = folderName(dir)
    head.title = dir
    head.addEventListener('click', async (e) => {
      const act = (e.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act
      if (act === 'color') return hooks.onChooseFolderColor(dir, colorButton)
      if (act === 'new') return startCreate(dir)
      if (act === 'today') return openToday(dir)
      if (act === 'remove') {
        await workspace.remove('folders', dir)
        return refresh()
      }
      if (expanded.has(dir)) expanded.delete(dir)
      else {
        expanded.add(dir)
        await load(dir)
      }
      save()
      render()
    })
    const out: HTMLElement[] = [head]
    if (!open) return out

    if (creatingIn === dir) {
      const r = row(depth + 1, 'sb-file sb-creating', `<span class="sb-icon">${icons.file}</span><input spellcheck="false">`)
      const input = r.querySelector('input')!
      input.value = draftName
      input.addEventListener('input', () => { draftName = input.value })
      let finished = false
      const finish = async (create: boolean) => {
        if (finished) return
        finished = true
        creatingIn = null
        if (create && input.value.trim()) {
          try {
            const path = await workspace.createFile(dir, input.value.trim())
            await load(dir)
            hooks.open(path)
          } catch (err) {
            alert(`Could not create the file.\n\n${err}`)
          }
        }
        render()
      }
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); void finish(true) }
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); void finish(false) }
      })
      input.addEventListener('blur', () => {
        // Still the active element: the whole window lost focus, the user isn't done typing.
        if (!rendering && document.activeElement !== input) void finish(true)
      })
      out.push(r)
      requestAnimationFrame(() => {
        input.focus()
        if (draftName === NEW_FILE_NAME) input.select()
        else input.setSelectionRange(draftName.length, draftName.length)
      })
    }

    const entries = listings.get(dir)
    if (!entries) {
      out.push(row(depth + 1, 'sb-empty', 'Loading…'))
      void load(dir).then(render)
      return out
    }
    for (const entry of entries) {
      if (entry.dir) {
        out.push(...renderDir(entry.path, depth + 1, false))
        continue
      }
      const r = row(depth + 1, `sb-file${entry.path === current ? ' current' : ''}`, `<span class="sb-icon">${icons.file}</span><span class="sb-name"></span>`)
      r.dataset.colorFile = entry.path
      r.querySelector('.sb-name')!.textContent = stem(entry.name)
      r.title = entry.path
      r.addEventListener('click', () => hooks.open(entry.path))
      bindFileMenu(r, entry.path)
      out.push(r)
    }
    if (!entries.length && creatingIn !== dir) out.push(row(depth + 1, 'sb-empty', 'No Markdown files'))
    return out
  }

  function section(title: string, action?: { label: string; title: string; run: () => void }) {
    const head = document.createElement('div')
    head.className = 'sb-section'
    head.innerHTML = '<span></span>'
    head.firstElementChild!.textContent = title
    if (action) {
      const b = document.createElement('button')
      b.type = 'button'
      b.textContent = action.label
      b.title = action.title
      b.addEventListener('click', action.run)
      head.append(b)
    }
    return head
  }

  /** True for files inside a pinned folder (at any depth); those show in the folder tree instead. */
  const inPinnedFolder = (path: string) => folders.some((dir) => path.startsWith(dir.endsWith('/') ? dir : `${dir}/`))

  function renderRecent(): HTMLElement[] {
    const files = recent.filter((path) => !inPinnedFolder(path))
    if (!files.length) return []
    const current = hooks.currentPath()
    const rows = files.map((path) => {
      const r = row(0, `sb-file sb-recent${path === current ? ' current' : ''}`,
        `<span class="sb-icon">${icons.file}</span><span class="sb-name"></span><span class="sb-where"></span>
         <span class="sb-actions"><button type="button" data-act="forget" title="Remove from Recent">×</button></span>`)
      r.dataset.colorFile = path
      r.querySelector('.sb-name')!.textContent = stem(path)
      r.querySelector('.sb-where')!.textContent = folderName(dirname(path))
      r.title = path
      r.addEventListener('click', async (e) => {
        if ((e.target as HTMLElement).closest('[data-act=forget]')) {
          await workspace.remove('files', path)
          return refresh()
        }
        hooks.open(path)
      })
      bindFileMenu(r, path)
      return r
    })
    return [section('Recent'), ...rows]
  }

  function refreshColors() {
    tree.querySelectorAll<HTMLElement>('[data-color-folder]').forEach((row) => applyPathColor(row, hooks.folderColor(row.dataset.colorFolder!)))
    tree.querySelectorAll<HTMLElement>('[data-color-file]').forEach((row) => applyPathColor(row, hooks.fileColor(row.dataset.colorFile!)))
  }

  function render() {
    const folderRows = folders.length
      ? folders.flatMap((dir) => renderDir(dir, 0, true))
      : [Object.assign(document.createElement('p'), { className: 'sb-hint', textContent: 'Open a folder to keep it here, also after restarting md-light.' })]
    rendering = true
    tree.replaceChildren(
      ...renderRecent(),
      section('Folders', { label: '+', title: 'Open Folder… (⇧⌘O)', run: () => void openFolder() }),
      ...folderRows,
    )
    rendering = false
    refreshColors()
  }

  /** Pins a folder to the sidebar (kept across restarts). */
  async function openFolder(dir?: string | null) {
    dir ??= await workspace.pickFolder()
    if (!dir) return
    await workspace.add('folders', dir)
    expanded.add(dir)
    save()
    if (state.tab !== 'files') show('files')
    else await refresh()
  }

  /** Opens today's lecture note in `dir`, creating it if needed. */
  async function openToday(dir: string) {
    try {
      const path = await todaysLecture(dir, hooks.lectureSettings())
      expanded.add(dir)
      save()
      await load(dir)
      if (state.tab !== 'files') show('files')
      else render()
      hooks.open(path)
    } catch (err) {
      alert(`Could not create today’s lecture note.\n\n${err}`)
    }
  }

  function startCreate(dir: string) {
    creatingIn = dir
    draftName = NEW_FILE_NAME
    expanded.add(dir)
    save()
    void load(dir).then(render)
  }

  /** Re-reads the folder list and every expanded folder. */
  async function refresh() {
    ;[folders, recent] = await Promise.all([workspace.list('folders'), workspace.list('files')])
    await Promise.all([...expanded].map(load))
    render()
  }

  /** Highlights `path`; inside a pinned folder, also expands the folders leading to it. */
  async function reveal(path: string) {
    const dir = dirname(path)
    for (const top of folders) {
      if (dir !== top && !dir.startsWith(`${top}/`)) continue
      for (let d = dir; d.length >= top.length; d = dirname(d)) {
        expanded.add(d)
        if (d === top) break
      }
    }
    save()
    await refresh()
    tree.querySelector('.sb-file.current')?.scrollIntoView({ block: 'nearest' })
  }

  // ------------------------------------------------------------ outline

  function renderOutline() {
    if (state.tab !== 'outline') return
    const headings = hooks.headings()
    if (!headings.length) {
      outline.innerHTML = '<p class="sb-hint">Headings of this document appear here.</p>'
      return
    }
    const min = Math.min(...headings.map((h) => h.level))
    outline.replaceChildren(...headings.map((h) => {
      const r = document.createElement('div')
      r.className = `sb-row sb-heading level-${h.level}`
      r.style.paddingLeft = `${10 + (h.level - min) * 14}px`
      r.textContent = h.text || 'Untitled'
      r.addEventListener('click', () => hooks.goToHeading(h))
      return r
    }))
  }

  // ------------------------------------------------------------ wiring

  el.querySelectorAll<HTMLButtonElement>('.sb-tabs button').forEach((b) =>
    b.addEventListener('click', () => show(b.dataset.tab as Tab)))

  const resizer = el.querySelector<HTMLDivElement>('.sb-resizer')!
  resizer.addEventListener('pointerdown', (e) => {
    e.preventDefault()
    resizer.setPointerCapture(e.pointerId)
    const startX = e.clientX
    const startW = state.width
    const move = (ev: PointerEvent) => {
      state.width = Math.max(180, Math.min(480, startW + ev.clientX - startX))
      el.style.width = `${state.width}px`
    }
    const up = () => {
      resizer.removeEventListener('pointermove', move)
      resizer.removeEventListener('pointerup', up)
      save()
    }
    resizer.addEventListener('pointermove', move)
    resizer.addEventListener('pointerup', up)
  })

  workspace.onChanged('folders', (list) => {
    folders = list
    render()
  })
  workspace.onChanged('files', (list) => {
    recent = list
    render()
  })
  window.addEventListener('focus', () => { if (state.tab === 'files') void refresh() })

  function show(tab: Tab) {
    state.tab = tab
    save()
    applyLayout()
    if (tab === 'files') void refresh()
  }

  /** The sidebar button: open on the folder list, or close. */
  function toggle(tab: Tab = 'files') {
    if (state.tab === tab) state.tab = null
    else state.tab = tab
    save()
    applyLayout()
    if (state.tab === 'files') void refresh()
  }

  applyLayout()
  void refresh()

  return {
    toggle,
    show,
    refresh,
    refreshColors,
    reveal,
    openFolder,
    openToday,
    folders: () => folders,
    refreshOutline: renderOutline,
    tab: () => state.tab,
  }
}
