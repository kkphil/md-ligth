/** Thin layer over the native side of the app: dialogs, files, windows, links. */
import { convertFileSrc, invoke } from '@tauri-apps/api/core'
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow'
import { ask, message, open, save } from '@tauri-apps/plugin-dialog'
import { openUrl, revealItemInDir } from '@tauri-apps/plugin-opener'
import { dirname, isAbsolute, resolve } from './paths'

export type CloseChoice = 'save' | 'discard' | 'cancel'
export interface FileSnapshot { content: string; revision: string }
export type DiskChange = { status: 'unchanged' | 'missing' } | { status: 'changed'; snapshot: FileSnapshot }

export const isMac = /Mac/.test(navigator.userAgent)

const MD_FILTERS = [{ name: 'Markdown', extensions: ['md', 'markdown', 'mdown', 'mkd', 'txt'] }]

export const fileName = (path: string | null) =>
  path ? path.split(/[\\/]/).pop() || path : 'Untitled'

export const platform = {
  async pickFile(): Promise<string | null> {
    return open({ multiple: false, directory: false, filters: MD_FILTERS })
  },

  async read(path: string): Promise<FileSnapshot> {
    return invoke('read_file', { path })
  },

  async check(path: string, revision: string): Promise<DiskChange> {
    return invoke('check_file', { path, revision })
  },

  async write(path: string, content: string, create: boolean, expectedRevision: string | null, copyOf: string | null): Promise<string | null> {
    return invoke('write_file', { path, contents: content, create, expectedRevision, copyOf })
  },

  /** Asks where to save; returns the chosen path or null if cancelled. */
  async pickSavePath(suggested: string): Promise<string | null> {
    const path = await save({ defaultPath: suggested, filters: MD_FILTERS })
    if (!path) return null
    return /\.[a-z0-9]+$/i.test(fileName(path)) ? path : `${path}.md`
  },

  async askSaveChanges(name: string): Promise<CloseChoice> {
    const answer = await message(`Do you want to save the changes you made to “${name}”?\n\nYour changes will be lost if you don’t save them.`, {
      title: 'md-light',
      kind: 'warning',
      buttons: { yes: 'Save', no: 'Don’t Save', cancel: 'Cancel' },
    })
    if (answer === 'Yes' || answer === 'Save') return 'save'
    if (answer === 'No' || answer === 'Don’t Save') return 'discard'
    return 'cancel'
  },

  async ask(text: string, okLabel: string): Promise<boolean> {
    return ask(text, { title: 'md-light', kind: 'info', okLabel, cancelLabel: 'Cancel' })
  },

  async confirmTrash(path: string): Promise<boolean> {
    return ask(`Move “${fileName(path)}” to Trash?\n\n${path}`, {
      title: 'md-light', kind: 'warning', okLabel: 'Move to Trash', cancelLabel: 'Cancel',
    })
  },

  /** Image files to insert. */
  async pickImages(): Promise<string[]> {
    const picked = await open({ multiple: true, directory: false, filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'tif', 'tiff', 'avif', 'heic'] }] })
    return picked ?? []
  },

  /** Asks where to put a PDF; null if cancelled. */
  async pickPdfPath(suggested: string): Promise<string | null> {
    const path = await save({ defaultPath: suggested, filters: [{ name: 'PDF', extensions: ['pdf'] }] })
    if (!path) return null
    return /\.pdf$/i.test(path) ? path : `${path}.pdf`
  },

  /** Prints the page to `path`; paper size in points. Opens the print dialog where there is no direct export. */
  async exportPdf(path: string, paper: { width: number; height: number }) {
    await invoke('export_pdf', { path, ...paper })
  },

  reveal(path: string) {
    void revealItemInDir(path)
  },

  setTitle(title: string) {
    document.title = title
    void getCurrentWebviewWindow().setTitle(title)
  },

  /** Image sources relative to the document are loaded through Tauri's asset protocol. */
  resolveImage(src: string, docPath: string | null): string {
    if (!src || /^[a-z][a-z0-9+.-]*:/i.test(src)) return src
    let path = src
    try { path = decodeURIComponent(src) } catch { /* a literal % in the file name, e.g. 100%.png */ }
    if (!docPath && !isAbsolute(path)) return src
    // The asset protocol rejects paths that still contain `..`.
    return convertFileSrc(resolve(docPath ? dirname(docPath) : '/', path))
  },

  async openLink(href: string) {
    if (!/^(https?|mailto):/i.test(href)) return
    await openUrl(href)
  },

  async openLinkedFile(path: string, documentPath: string | null) {
    await invoke('open_linked_file', { path, documentPath })
  },

  newWindow() {
    void invoke('new_window')
  },
}
