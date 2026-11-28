/**
 * Folders and files for the sidebar and the title popover: listing, creating,
 * renaming/moving, the folders the user pinned and the files opened recently.
 */
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { open } from '@tauri-apps/plugin-dialog'
import { basename, dirname } from './paths'

export interface DirEntry { name: string; path: string; dir: boolean }

/** "folders": pinned by the user, kept until removed. "files": recently opened, newest first. */
export type PathKind = 'folders' | 'files'

export const workspace = {
  async listDir(dir: string): Promise<DirEntry[]> {
    return invoke<DirEntry[]>('list_dir', { dir })
  },

  async quickOpenFiles(): Promise<string[]> {
    return invoke('quick_open_files')
  },

  /** Creates an empty Markdown file (never overwrites) and returns its path. */
  async createFile(dir: string, name: string): Promise<string> {
    return invoke<string>('create_file', { dir, name })
  },

  async rename(from: string, to: string): Promise<void> {
    return invoke('rename_file', { from, to })
  },

  async trash(path: string): Promise<void> {
    return invoke('trash_file', { path })
  },

  async list(kind: PathKind): Promise<string[]> {
    return invoke<string[]>('list_paths', { kind })
  },

  /** Pins a folder, or records a file as recently opened. */
  async add(kind: PathKind, path: string): Promise<void> {
    await invoke('add_path', { kind, path })
  },

  async remove(kind: PathKind, path: string): Promise<void> {
    await invoke('remove_path', { kind, path })
  },

  /** Keeps a renamed/moved file in the recent list at its place. */
  async renameRecent(from: string, to: string): Promise<void> {
    await invoke('rename_path', { kind: 'files', from, to })
  },

  onChanged(kind: PathKind, cb: (paths: string[]) => void) {
    void listen<string[]>(kind === 'folders' ? 'folders-changed' : 'recent-files-changed', (e) => cb(e.payload))
  },

  async pickFolder(): Promise<string | null> {
    const dir = await open({ directory: true, multiple: false })
    return typeof dir === 'string' ? dir : null
  },

  async documentsDir(): Promise<string> {
    return invoke<string>('documents_dir')
  },
}

/** The lecture note for a day, in the VL_YY_MM_DD scheme: `VL_26_11_28` (without `.md`). */
export function lectureName(date = new Date()) {
  const two = (n: number) => String(n).padStart(2, '0')
  return `VL_${two(date.getFullYear() % 100)}_${two(date.getMonth() + 1)}_${two(date.getDate())}`
}

/** Today's lecture note in `dir`: the existing file, or a new empty one. */
export async function todaysLecture(dir: string): Promise<string> {
  const name = `${lectureName()}.md`.toLowerCase()
  const existing = (await workspace.listDir(dir)).find((e) => !e.dir && e.name.toLowerCase() === name)
  return existing?.path ?? workspace.createFile(dir, lectureName())
}

export const folderName = (dir: string) => basename(dir) || dir
export const parentName = (dir: string) => basename(dirname(dir))
