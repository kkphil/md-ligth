import '@milkdown/kit/prose/view/style/prosemirror.css'
import '@milkdown/kit/prose/tables/style/tables.css'
import '@milkdown/kit/prose/gapcursor/style/gapcursor.css'
import './style.css'

import { invoke } from '@tauri-apps/api/core'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
import { BLOCK_COMMANDS, type BlockCommand, createEditor, INLINE_COMMANDS, type InlineCommand } from './editor'
import { createFindBar, createSourceHighlights, findRanges, sourceLineTop } from './find'
import { cleanedClipboardProse, readClipboardTable } from './clipboard'
import { setReplacements } from './extensions/markdown'
import { IMAGE_EXT, type ImageSource, imageAlt, placeImage } from './images'
import { fileName, isMac, platform, type DiskChange, type FileSnapshot } from './platform'
import { createColorPicker, createPathColors, type PathColor } from './path-colors'
import { applyAppearance, loadSettings, onSettingsChanged, saveSettings, type Settings } from './settings'
import { createSettingsDialog } from './settings-ui'
import { createSidebar, type Heading } from './sidebar'
import * as source from './source'
import { createTitlebar, type Stats } from './titlebar'
import { basename, dirname, isAbsolute, join, localLinkPath, stem } from './paths'
import { toast } from './toast'
import { createPalette } from './palette'
import { createPdfDialog } from './pdf/dialog'
import { workspace } from './workspace'

declare global {
  interface Window {
    __MDL_INITIAL_FILE__?: string | null
    __MDL_RESTORED_VIEW__?: { scroll_top: number; source: boolean } | null
    __MDL_NATIVE_TITLEBAR__?: boolean
  }
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const editorEl = $<HTMLDivElement>('editor')
const sourceEl = $<HTMLTextAreaElement>('source')
const scroller = $<HTMLElement>('scroller')

// ---------------------------------------------------------------------------
// Document state
// ---------------------------------------------------------------------------

let filePath: string | null = null
let untitledColor: PathColor | null = null
let mode: 'rich' | 'source' = 'rich'
// While in source mode, the text and dirtiness at the moment we switched (or last saved).
let sourceBaseline = ''
let sourceBaselineDirty = false
let sourceAtLastRender = ''
let lastReportedDirty = false
let diskSnapshot: FileSnapshot | null = null
let externalChange: DiskChange | null = null
let checkingDisk = false
let writingFile = false

let settings: Settings = await loadSettings()
applyAppearance(settings)

const editor = await createEditor(editorEl, {
  onChange: scheduleRefresh,
  resolveImage: (src) => platform.resolveImage(src, filePath),
  openLink: (href) => void followLink(href),
  cleanPdfPaste: () => settings.cleanPdfPaste,
  onCommand: (id) => void run(id),
  onImageFiles: (files, pos) => void insertImages(files.map((f) => ({ kind: 'data', data: f, name: f.name })), pos),
  onPastedImageUrls: (urls) => void localizeOnlineImages(urls),
})

function applySettings(next: Settings) {
  const lectureChanged = next.lectureTemplate !== settings.lectureTemplate || next.lectureRegex !== settings.lectureRegex
  const inheritanceChanged = next.inheritFolderColors !== settings.inheritFolderColors
  settings = next
  applyAppearance(settings)
  setReplacements(settings.replacements)
  editor.setSpellcheck(settings.spellcheck)
  sourceEl.spellcheck = settings.spellcheck
  settingsDialog.refresh()
  if (lectureChanged) void sidebar.refresh().catch(console.error)
  if (inheritanceChanged) {
    titlebar.refreshColor()
    sidebar.refreshColors()
  }
  scheduleRefresh()
}
const settingsDialog = createSettingsDialog(() => settings, (next) => {
  applySettings(next)
  void saveSettings(next).catch(() => toast('Could not save settings.'))
})
onSettingsChanged(applySettings)

const currentMarkdown = () => (mode === 'source' ? sourceEl.value : editor.getMarkdown())

const isDirty = () =>
  mode === 'source' ? sourceBaselineDirty || sourceEl.value !== sourceBaseline : editor.isDirty()

function markClean() {
  if (mode === 'source') {
    sourceBaseline = sourceEl.value
    sourceBaselineDirty = false
    editor.markDirty() // it still holds the text from before source mode, not what was saved
  } else {
    editor.markClean()
  }
}

const isPristine = () =>
  filePath === null && !isDirty() && (mode === 'source' ? sourceEl.value.trim() === '' : editor.isEmpty())

// ---------------------------------------------------------------------------
// Title bar and sidebar
// ---------------------------------------------------------------------------

function stats(): Stats {
  const rich = mode === 'rich' ? editor.stats() : null
  const text = rich ? rich.text : source.plainText(sourceEl.value)
  const paragraphs = rich ? rich.paragraphs : sourceEl.value.split(/\n\s*\n/).filter((b) => b.trim()).length
  return {
    words: text.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu)?.length ?? 0,
    characters: text.replace(/\n/g, '').length,
    charactersNoSpaces: text.replace(/\s/g, '').length,
    paragraphs,
  }
}

function headings(): Heading[] {
  if (mode === 'rich') return editor.headings()
  const out: Heading[] = []
  const isCode = source.fenceTracker()
  let offset = 0
  for (const line of sourceEl.value.split('\n')) {
    // Closing #s need a space before them: `# C#` is about C#.
    const m = isCode(line) ? null : /^(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/.exec(line)
    if (m) out.push({ level: m[1].length, text: m[2].replace(/\\([!-/:-@[-`{-~])/g, '$1'), pos: offset })
    offset += line.length + 1
  }
  return out
}

function goToHeading(h: Heading) {
  if (mode === 'rich') return editor.goTo(h.pos)
  sourceEl.focus({ preventScroll: true })
  sourceEl.setSelectionRange(h.pos, h.pos)
  scroller.scrollTo({ top: sourceLineTop(sourceEl, scroller, h.pos) - 16, behavior: 'smooth' })
}

/** Adds the file to "Recent" in the sidebar and highlights it there. */
function noteFile(path: string) {
  void workspace.add('files', path).then(() => sidebar.reveal(path))
}

const colorPicker = createColorPicker()
const pathColors = createPathColors(() => {
  titlebar.refreshColor()
  sidebar.refreshColors()
})
const inheritedColor = (path: string) => settings.inheritFolderColors ? pathColors.inherited(path) : null
const documentColor = (path: string) => pathColors.file(path) ?? inheritedColor(path)

const titlebar = createTitlebar($('titlebar'), {
  docPath: () => filePath,
  color: () => filePath ? documentColor(filePath) : untitledColor,
  onChooseColor(anchor) {
    const path = filePath
    colorPicker.open(anchor, 'file', path ? pathColors.file(path) : untitledColor, path ? inheritedColor(path) : null, (color) => {
      if (path) return pathColors.set('file', path, color)
      untitledColor = color
      titlebar.refreshColor()
    })
  },
  isDirty,
  commit: (path) => (filePath ? moveTo(path) : saveNewAt(path)),
  stats,
  onToggleSidebar: () => sidebar.toggle('files'),
  onOutline: () => sidebar.toggle('outline'),
  onToggleSource: () => void run('toggle_source'),
  sourceMode: () => mode === 'source',
  sidebarTab: () => sidebar.tab(),
})

const sidebar = createSidebar($('sidebar'), {
  currentPath: () => filePath,
  fileColor: documentColor,
  folderColor: pathColors.folder,
  onChooseFolderColor(path, anchor) {
    colorPicker.open(anchor, 'folder', pathColors.folder(path), null, (color) => pathColors.set('folder', path, color))
  },
  open: openFromList,
  trash: isMac ? trashFromSidebar : undefined,
  lectureSettings: () => settings,
  headings,
  goToHeading,
  onLayoutChange: () => queueMicrotask(() => titlebar.refresh()),
})

const highlightSource = createSourceHighlights(sourceEl, scroller)
const findBar = createFindBar($('titlebar'), {
  matches: (query) => mode === 'source' ? findRanges(sourceEl.value, query) : editor.find(query),
  highlight(ranges, active, reveal) {
    if (mode === 'source') highlightSource(ranges, active, reveal)
    else {
      highlightSource([], -1, false)
      editor.highlightFind(ranges, active, reveal ? scroller : null)
    }
  },
  replace(ranges, text) {
    if (mode === 'rich') return editor.replaceFind(ranges, text)
    const start = ranges[0].from
    let end = start
    let replacement = ''
    for (const r of ranges) {
      replacement += sourceEl.value.slice(end, r.from) + text
      end = r.to
    }
    source.replace(sourceEl, start, end, replacement)
  },
  focusEditor(range) {
    if (mode === 'source') {
      sourceEl.focus({ preventScroll: true })
      if (range) sourceEl.setSelectionRange(range.from, range.to)
    } else if (range) editor.selectFind(range)
    else editor.focus()
  },
})
const diskNotice = document.createElement('div')
diskNotice.className = 'disk-notice'
diskNotice.hidden = true
diskNotice.innerHTML = `<span role="status"></span><button type="button">Save a Copy…</button><button type="button">Use Disk Version</button>`
$('titlebar').after(diskNotice)
const diskMessage = diskNotice.querySelector('span')!
const [copyButton, reloadButton] = [...diskNotice.querySelectorAll('button')]
copyButton.onclick = () => { void saveCopy() }
reloadButton.onclick = () => { void useDiskVersion() }
/** Recent files, then every Markdown file in the pinned folders (subfolders included). */
async function paletteFiles() {
  const [recent, pinned, files] = await Promise.all([
    workspace.list('files'), workspace.list('folders'), workspace.quickOpenFiles(),
  ])
  return [...new Set([...recent, ...files])].map((path) => ({
    path, root: pinned.find((dir) => path.startsWith(dir.endsWith('/') ? dir : `${dir}/`)),
  }))
}

const palette = createPalette({
  run: (command) => void run(command),
  files: paletteFiles,
  openFile: openFromList,
  headings,
  goToHeading,
  pinnedFolders: () => sidebar.folders(),
  openToday: (dir) => void sidebar.openToday(dir),
  focusEditor: () => (mode === 'source' ? sourceEl.focus({ preventScroll: true }) : editor.focus()),
})

// ---------------------------------------------------------------------------
// Title, status bar, word count
// ---------------------------------------------------------------------------

let refreshQueued = false
function scheduleRefresh() {
  if (refreshQueued) return
  refreshQueued = true
  requestAnimationFrame(() => {
    refreshQueued = false
    refresh()
  })
}

function refresh() {
  const dirty = isDirty()
  const name = fileName(filePath)
  platform.setTitle(`${name}${dirty ? ' — Edited' : ''}`)
  document.body.classList.toggle('dirty', dirty)
  titlebar.refresh()
  sidebar.refreshOutline()
  findBar.update()
  diskNotice.hidden = !externalChange
  reloadButton.hidden = externalChange?.status !== 'changed'
  diskMessage.textContent = externalChange?.status === 'missing'
    ? 'The file is no longer at this location.' : 'The file changed on disk.'

  if (dirty !== lastReportedDirty) {
    lastReportedDirty = dirty
    void invoke('set_dirty', { dirty })
  }
  scheduleAutoSave(dirty)
}

let autoSaveTimer: number | undefined
function scheduleAutoSave(dirty: boolean) {
  clearTimeout(autoSaveTimer)
  if (!settings.autoSave || !dirty || !filePath || externalChange || writingFile) return
  autoSaveTimer = window.setTimeout(() => { if (isDirty()) void saveFile() }, settings.autoSaveDelay)
}

// ---------------------------------------------------------------------------
// Rich ⇄ source mode (⌘/)
// ---------------------------------------------------------------------------

function scrollRatio() {
  const max = scroller.scrollHeight - scroller.clientHeight
  return max > 0 ? scroller.scrollTop / max : 0
}
function restoreScroll(ratio: number) {
  scroller.scrollTop = ratio * (scroller.scrollHeight - scroller.clientHeight)
}

let sessionTimer: number | undefined
function scheduleSessionView() {
  clearTimeout(sessionTimer)
  sessionTimer = window.setTimeout(() => void recordSessionView(), 180)
}

async function recordSessionView() {
  clearTimeout(sessionTimer)
  if (!filePath) return
  await invoke('record_view', { path: filePath, scrollTop: scroller.scrollTop, source: mode === 'source' }).catch(console.error)
}

function setMode(next: 'rich' | 'source') {
  if (next === mode) return
  const ratio = scrollRatio()
  if (next === 'source') {
    const md = editor.getMarkdown()
    sourceBaselineDirty = editor.isDirty()
    sourceAtLastRender = sourceBaseline = md
    sourceEl.value = md
    mode = 'source'
    editorEl.hidden = true
    sourceEl.hidden = false
    source.autosize(sourceEl)
    sourceEl.focus()
    sourceEl.setSelectionRange(0, 0)
  } else {
    const dirty = isDirty()
    if (sourceEl.value !== sourceAtLastRender) editor.setMarkdown(sourceEl.value, false)
    if (!dirty) editor.markClean()
    else if (!editor.isDirty()) editor.markDirty() // e.g. `*` bullets changed to `-`
    mode = 'rich'
    sourceEl.hidden = true
    editorEl.hidden = false
    editor.focus()
  }
  document.body.dataset.mode = mode
  restoreScroll(ratio)
  scheduleSessionView()
  refresh()
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

function load(path: string, snapshot: FileSnapshot, opened = true) {
  const { content } = snapshot
  const top = opened ? 0 : scroller.scrollTop
  if (opened) {
    colorPicker.close()
    untitledColor = null
  }
  filePath = path
  diskSnapshot = snapshot
  externalChange = null
  editor.setMarkdown(content)
  if (mode === 'source') {
    sourceEl.value = content
    source.autosize(sourceEl)
    // Read it back: the textarea turns CRLF into LF, which is not an edit.
    sourceAtLastRender = sourceBaseline = sourceEl.value
    sourceBaselineDirty = false
  }
  scroller.scrollTop = top
  scheduleSessionView()
  refresh()
  if (opened) noteFile(path)
}

async function checkExternalChanges(duringSave = false) {
  const path = filePath
  const baseline = diskSnapshot
  if (!path || !baseline || (!duringSave && (checkingDisk || writingFile))) return
  checkingDisk = true
  try {
    const change = await platform.check(path, baseline.revision)
    if (path !== filePath || baseline !== diskSnapshot || (writingFile && !duringSave)) return
    if (change.status === 'unchanged' || (change.status === 'changed' && change.snapshot.content === baseline.content)) {
      if (change.status === 'changed') diskSnapshot = change.snapshot
      if (!externalChange) return
      externalChange = null
      refresh()
      return
    }
    if (change.status === 'changed' && !isDirty()) {
      load(path, change.snapshot, false)
      toast(`Reloaded “${fileName(path)}” from disk.`)
      return
    }
    if (change.status === 'missing' && externalChange?.status === 'missing') return
    if (change.status === 'changed' && externalChange?.status === 'changed'
      && change.snapshot.revision === externalChange.snapshot.revision) return
    externalChange = change
    refresh()
  } catch (error) {
    if (duringSave) console.warn('Could not check the latest disk version.', error)
  } finally {
    checkingDisk = false
  }
}

async function useDiskVersion() {
  const path = filePath
  if (!path || externalChange?.status !== 'changed') return
  if (isDirty() && !(await platform.ask(`Discard the unsaved edits to “${fileName(path)}” and load the disk version?`, 'Use Disk Version'))) return
  if (path !== filePath || externalChange?.status !== 'changed') return
  load(path, externalChange.snapshot, false)
}

async function trashFromSidebar(path: string) {
  try {
    if (await platform.confirmTrash(path)) await workspace.trash(path)
  } catch (err) {
    alert(`Could not move “${fileName(path)}” to Trash.\n\n${err}`)
  }
}

function onFilesTrashed(paths: string[]) {
  // An in-flight load may still be about to display one of these files.
  fileOpen = fileOpen.then(() => {
    if (!filePath || !paths.includes(filePath)) return
    const dirty = isDirty()
    const name = fileName(filePath)
    colorPicker.close()
    filePath = null
    diskSnapshot = externalChange = null
    if (dirty) {
      toast(`“${name}” moved to Trash. Unsaved edits were kept in this untitled document.`)
    } else {
      editor.setMarkdown('')
      sourceEl.value = sourceAtLastRender = sourceBaseline = ''
      sourceBaselineDirty = false
      if (mode === 'source') source.autosize(sourceEl)
      scroller.scrollTop = 0
    }
    refresh()
  }).catch(console.error)
  void sidebar.refresh().catch(console.error)
}

/** Title popover on a saved file: rename and/or move it. */
async function moveTo(path: string): Promise<boolean> {
  if (!filePath || path === filePath) return true
  try {
    const oldPath = filePath
    await workspace.rename(oldPath, path)
    colorPicker.close()
    filePath = path
    await pathColors.moveFile(oldPath, path).catch(() => toast('File moved, but its color could not be moved.'))
    await invoke('record_document', { path })
    scheduleSessionView()
    await workspace.renameRecent(oldPath, path)
    refresh()
    noteFile(path)
    void sidebar.refresh()
    return true
  } catch (err) {
    alert(`Could not rename the file.\n\n${err}`)
    return false
  }
}

/** Title popover on an untitled document: save it at `path` (never silently overwriting). */
async function saveNewAt(path: string): Promise<boolean> {
  const siblings = await workspace.listDir(dirname(path)).catch(() => [])
  if (siblings.some((e) => e.path === path) && !(await platform.ask(`“${fileName(path)}” already exists. Replace it?`, 'Replace'))) return false
  return writeTo(path)
}

let fileOpen = Promise.resolve()

function openFromList(path: string) {
  void openPath(path, { replace: settings.documentOpen === 'current' && !isPristine() })
}

/** Serializes loads so that the same blank window is only reused once. */
function openPath(path: string, { replace = false, initial = false }: {
  replace?: boolean; initial?: boolean
} = {}) {
  fileOpen = fileOpen.then(async () => {
    if (path === filePath) return
    if (replace && !(await confirmClose())) return
    const snapshot = !initial
      ? await invoke<FileSnapshot | null>('open_document', { path, reuseWindow: replace || isPristine() })
      : await platform.read(path)
    if (snapshot === null) return // The native app opened or focused another window.
    // Typing while the file was loading can make the blank window ineligible.
    if (!initial && !replace && !isPristine()) {
      await invoke('record_document', { path: filePath })
      await invoke('open_document', { path, reuseWindow: false })
      return
    }
    load(path, snapshot)
    if (mode === 'rich') editor.focus()
    else sourceEl.focus()
  }).catch(async (err) => {
    if (initial) await invoke('record_document', { path: null }).catch(console.error)
    alert(`Could not open ${path}\n\n${err}`)
  })
  return fileOpen
}

async function followLink(href: string) {
  const target = localLinkPath(href)
  if (target && !filePath && !isAbsolute(target)) {
    toast('Save this document to open relative file links.')
    return
  }
  try {
    if (target) await platform.openLinkedFile(target, filePath)
    else if (/^file:/i.test(href.trim())) toast('This file link has an invalid or unsupported path.')
    else await platform.openLink(href.trim())
  } catch (error) {
    toast(`Could not open “${target ? basename(target) : href}”. ${error}`)
  }
}

let pickingFile = false
async function openDialog() {
  if (pickingFile) return
  pickingFile = true
  try {
    const path = await platform.pickFile()
    if (path) await openPath(path)
  } catch (err) {
    alert(`Could not open the file.\n\n${err}`)
  } finally {
    pickingFile = false
  }
}

async function saveAs(): Promise<boolean> {
  if (externalChange) return saveCopy()
  const path = await platform.pickSavePath(filePath ?? 'Untitled.md')
  if (!path) return false
  return writeTo(path, true)
}

async function saveFile(): Promise<boolean> {
  if (externalChange) return saveCopy()
  return filePath ? writeTo(filePath) : saveAs()
}

async function saveCopy(): Promise<boolean> {
  const original = filePath
  if (!original) return false
  const target = await platform.pickSavePath(join(dirname(original), `${stem(original)} copy.md`))
  if (!target || original !== filePath) return false
  return writeTo(target, true, original)
}

async function writeTo(path: string, create = path !== filePath, copyOf: string | null = null): Promise<boolean> {
  if (writingFile) return false
  const originalPath = filePath
  const baseline = path === originalPath ? diskSnapshot : null
  const edited = currentMarkdown()
  const md = edited.endsWith('\n') ? edited : `${edited}\n`
  writingFile = true
  let saved = false
  try {
    let revision = await platform.write(path, md, create, baseline?.revision ?? null, copyOf)
    if (!revision && baseline && filePath === originalPath) {
      await checkExternalChanges(true)
      if (!externalChange && diskSnapshot?.content === baseline.content && currentMarkdown() === edited) {
        revision = await platform.write(path, md, create, diskSnapshot.revision, copyOf)
      }
    }
    if (!revision) {
      if (baseline) await checkExternalChanges(true)
      else alert(`Could not save ${path}. The destination changed during the save.`)
      return false
    }
    if (filePath !== originalPath) return false
    if (path !== filePath) await invoke('record_document', { path })
    if (filePath !== originalPath) return false
    filePath = path
    if (!originalPath) {
      colorPicker.close()
      const color = untitledColor
      untitledColor = null
      if (color) await pathColors.set('file', path, color).catch(() => toast('File saved, but its color could not be saved.'))
    }
    diskSnapshot = { content: md, revision }
    externalChange = null
    if (currentMarkdown() === edited) markClean()
    scheduleSessionView()
    refresh()
    noteFile(path)
    saved = true
    return true
  } catch (err) {
    alert(`Could not save ${path}\n\n${err}`)
    return false
  } finally {
    writingFile = false
    if (saved) scheduleAutoSave(isDirty())
  }
}

// ---------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------

/** Images go next to the document, so an untitled one has to be saved first. */
async function ensureSaved(): Promise<string | null> {
  const ok = await platform.ask('Save this document first? Images are stored relative to the document’s location.', 'Save…')
  if (!ok) return null
  return (await saveAs()) ? filePath : null
}

/** `ensureSaved` for a batch of images: asks once, also when the user declines. */
function saveOnce() {
  let answer: Promise<string | null> | undefined
  return () => (answer ??= ensureSaved())
}

function frontMatterFolder() {
  if (mode === 'rich') return editor.frontMatter('typora-copy-images-to')
  const m = /^---\n[\s\S]*?^typora-copy-images-to:\s*(.+?)\s*$[\s\S]*?^---$/m.exec(sourceEl.value)
  return m ? m[1].replace(/^(['"])(.*)\1$/, '$2') : null
}

/** Copies/saves images according to the settings and inserts them (at `pos` or the caret). */
async function insertImages(sources: ImageSource[], pos?: number) {
  const ensureSaved = saveOnce()
  for (const image of sources) {
    try {
      const src = await placeImage(image, { settings, docPath: filePath, frontMatterFolder: frontMatterFolder(), ensureSaved })
      if (!src) continue
      const alt = image.kind === 'data' ? imageAlt(image.name) || imageAlt(src) : imageAlt(src)
      if (mode === 'source') {
        // On its own line, with the caret on the line below.
        const at = sourceEl.selectionStart
        const value = sourceEl.value
        const before = at > 0 && value[at - 1] !== '\n' ? '\n\n' : at > 1 && value[at - 2] !== '\n' ? '\n' : ''
        sourceEl.setRangeText(`${before}![${alt}](${src})\n\n`, at, sourceEl.selectionEnd, 'end')
        sourceEl.dispatchEvent(new Event('input'))
      } else {
        editor.insertImage(src, alt, pos)
        pos = undefined
      }
    } catch (err) {
      alert(`Could not insert the image.\n\n${err}`)
    }
  }
}

/** "Apply above rules to online images": download images that came in with pasted web content. */
async function localizeOnlineImages(urls: string[]) {
  if (!settings.imageApplyOnline || mode !== 'rich') return
  const ensureSaved = saveOnce()
  for (const url of new Set(urls)) {
    try {
      const local = await placeImage({ kind: 'url', url }, { settings, docPath: filePath, frontMatterFolder: frontMatterFolder(), ensureSaved })
      if (local && local !== url) editor.replaceImageSrc(url, local)
    } catch (err) {
      console.warn('Could not download', url, err)
    }
  }
}

async function insertImageDialog() {
  const picked = await platform.pickImages()
  if (!picked.length) return
  await insertImages(picked.map((path): ImageSource => ({ kind: 'file', path })))
}

// ---------------------------------------------------------------------------
// PDF export: a dialog lays the document out on pages (src/pdf), which are then printed.
// ---------------------------------------------------------------------------

const pdfDialog = createPdfDialog({
  options: () => settings.pdf,
  save(pdf) {
    settings = { ...settings, pdf }
    void saveSettings(settings).catch(() => toast('Could not save settings.'))
  },
  pickPath() {
    const name = `${filePath ? stem(filePath) : 'Untitled'}.pdf`
    return platform.pickPdfPath(filePath ? join(dirname(filePath), name) : name)
  },
  print: platform.exportPdf,
  done: (path) => toast(`Exported “${basename(path)}”`, { label: 'Show in Finder', run: () => platform.reveal(path) }),
})

function exportPdf() {
  if (mode === 'source') setMode('rich')
  pdfDialog.open(editorEl.querySelector<HTMLElement>('.ProseMirror')!)
}

/** Resolves true when the window may close (saved, discarded or nothing to save). */
async function confirmClose(): Promise<boolean> {
  if (!isDirty()) return true
  const choice = await platform.askSaveChanges(fileName(filePath))
  if (choice === 'cancel') return false
  if (choice === 'save') return saveFile()
  return true
}

async function pasteUnchanged() {
  const target = document.activeElement
  const path = filePath
  const input = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement ? target : null
  if (input ? input.readOnly || input.disabled || input.selectionStart === null : !editorEl.contains(target)) return
  try {
    const text = await invoke<string | null>('clipboard_text')
    if (!text || target !== document.activeElement || path !== filePath) return
    if (input) source.replace(input, input.selectionStart!, input.selectionEnd!, text)
    else editor.pastePlainText(text)
  } catch (error) {
    toast(`Could not read clipboard text: ${error}`)
  }
}

// ---------------------------------------------------------------------------
// Commands (from the app's menus, the / menu and the title bar)
// ---------------------------------------------------------------------------

const ZOOM_KEY = 'mdl-zoom'
let zoom = Number(safeGet(ZOOM_KEY)) || 1
applyZoom()
function applyZoom() {
  document.documentElement.style.setProperty('--zoom', String(zoom))
  if (mode === 'source') source.autosize(sourceEl)
  safeSet(ZOOM_KEY, String(zoom))
}
function safeGet(key: string) { try { return localStorage.getItem(key) } catch { return null } }
function safeSet(key: string, value: string) { try { localStorage.setItem(key, value) } catch { /* ignore */ } }

const BLOCKS = new Set(BLOCK_COMMANDS)
const INLINE = new Set(INLINE_COMMANDS)

async function run(command: string) {
  const table = /^table:(\d+):(\d+)$/.exec(command)
  if (table) {
    if (mode === 'source') source.table(sourceEl, +table[1], +table[2])
    else editor.insertTable(+table[1], +table[2])
    return scheduleRefresh()
  }
  if (BLOCKS.has(command)) {
    if (mode === 'source') source.block(sourceEl, command as BlockCommand)
    else editor.block(command as BlockCommand)
    return scheduleRefresh()
  }
  if (INLINE.has(command)) {
    if (mode === 'source') source.inline(sourceEl, command as InlineCommand)
    else editor.inline(command as InlineCommand)
    return scheduleRefresh()
  }
  switch (command) {
    case 'new': return platform.newWindow()
    case 'open': return openDialog()
    case 'quick_open': return palette.open('files')
    case 'find': return findBar.open()
    case 'save': return void saveFile()
    case 'save_as': return void saveAs()
    case 'toggle_source': return setMode(mode === 'rich' ? 'source' : 'rich')
    case 'image': return insertImageDialog()
    case 'settings': return settingsDialog.open()
    case 'palette': return palette.open()
    case 'fold':
    case 'unfold':
    case 'fold_all':
    case 'unfold_all':
      if (mode === 'source') setMode('rich')
      return editor.fold(command)
    case 'toggle_sidebar': return sidebar.toggle('files')
    case 'outline': return sidebar.toggle('outline')
    case 'add_folder': return sidebar.openFolder()
    case 'today': {
      // The open file's folder, else the first pinned folder.
      const dir = filePath ? dirname(filePath) : sidebar.folders()[0]
      if (dir) return sidebar.openToday(dir)
      if (await platform.ask('Open a course folder first? Today’s lecture note is created in it.', 'Open Folder…')) await sidebar.openFolder()
      return
    }
    case 'export_pdf': return exportPdf()
    case 'undo': return mode === 'source' ? void document.execCommand('undo') : editor.undo()
    case 'redo': return mode === 'source' ? void document.execCommand('redo') : editor.redo()
    case 'paste_raw': return pasteUnchanged()
    case 'zoom_in': zoom = Math.min(2, +(zoom + 0.1).toFixed(2)); return applyZoom()
    case 'zoom_out': zoom = Math.max(0.6, +(zoom - 0.1).toFixed(2)); return applyZoom()
    case 'zoom_reset': zoom = 1; return applyZoom()
    case 'close': {
      if (await confirmClose()) await getCurrentWebviewWindow().destroy()
      return
    }
    case 'quit': {
      // Sent by the app when quitting with unsaved documents, one window at a time.
      if (await confirmClose()) {
        await recordSessionView()
        await invoke('continue_quit')
      } else {
        await invoke('cancel_quit')
      }
      return
    }
  }
}

sourceEl.addEventListener('input', () => {
  source.autosize(sourceEl)
  scheduleRefresh()
})
sourceEl.addEventListener('keydown', (e) => source.handleKey(sourceEl, e))
sourceEl.addEventListener('paste', (event) => {
  if (source.inFencedCode(sourceEl)) return
  const rows = readClipboardTable(event.clipboardData)
  if (rows) {
    event.preventDefault()
    source.pasteTable(sourceEl, rows)
    return
  }
  const cleaned = settings.cleanPdfPaste ? cleanedClipboardProse(event.clipboardData) : null
  if (cleaned === null) return
  event.preventDefault()
  source.replace(sourceEl, sourceEl.selectionStart, sourceEl.selectionEnd, cleaned)
})
// Handle clicks in the paper's bottom padding before the browser places its own selection.
scroller.addEventListener('mousedown', (e) => {
  if (e.button !== 0 || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || e.defaultPrevented) return
  if (mode === 'rich') return editor.focusEndIfBelow(e)
  if (e.target !== scroller) return
  e.preventDefault()
  sourceEl.focus()
  sourceEl.setSelectionRange(sourceEl.value.length, sourceEl.value.length)
}, { capture: true })

const win = getCurrentWebviewWindow()
await pathColors.load().catch(() => toast('Could not load file and folder colors.'))
await win.listen<string>('update-failed', (e) => toast(`Update could not be installed: ${e.payload}`))
await win.listen<string[]>('files-trashed', (e) => onFilesTrashed(e.payload))
const initialFile = window.__MDL_INITIAL_FILE__
const restoredView = window.__MDL_RESTORED_VIEW__
if (restoredView ? restoredView.source : settings.defaultMode === 'source') setMode('source')
const initialOpen = initialFile ? openPath(initialFile, { initial: true }) : Promise.resolve()
await win.listen<string>('menu', (e) => run(e.payload))
await win.listen('files-pending', () => takePendingFiles())
// Dropped Markdown files open; dropped images are inserted where they land.
await getCurrentWebview().onDragDropEvent(async (e) => {
  if (e.payload.type !== 'drop') return
  const images = e.payload.paths.filter((p) => IMAGE_EXT.test(p))
  if (images.length) {
    const { x, y } = e.payload.position
    const pos = editor.posAtCoords(x / devicePixelRatio, y / devicePixelRatio) ?? undefined
    await insertImages(images.map((path) => ({ kind: 'file', path })), pos)
  }
  for (const path of e.payload.paths) if (/\.(md|markdown|mdown|mkd|txt)$/i.test(path)) await openPath(path)
})
await win.onCloseRequested(async (e) => {
  if (!(await confirmClose())) e.preventDefault()
})
await initialOpen
if (restoredView && filePath === initialFile) {
  // Let the restored editor mode lay out before applying its saved offset.
  await new Promise<void>((resolve) => requestAnimationFrame(() => {
    scroller.scrollTop = restoredView.scroll_top
    scheduleSessionView()
    resolve()
  }))
}
await takePendingFiles()

async function takePendingFiles() {
  const paths = await invoke<string[]>('take_pending_files')
  for (const path of paths) await openPath(path)
}

document.body.dataset.mode = mode
applySettings(settings)
refresh()
if (!sourceEl.hidden) sourceEl.focus({ preventScroll: true })
else editor.focus()
scroller.addEventListener('scroll', scheduleSessionView, { passive: true })
window.addEventListener('blur', () => void recordSessionView())
window.addEventListener('focus', () => void checkExternalChanges())
window.setInterval(() => {
  if (!document.hidden) void checkExternalChanges()
}, 1200)
