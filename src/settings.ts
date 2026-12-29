/** User preferences, shared by all windows (a JSON file in the app's config folder). */
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { DEFAULT_LECTURE_TEMPLATE, lectureNaming, type LectureSettings } from './lectures'
import { DEFAULT_PDF_OPTIONS, pdfOptions, setDefaultPaper, type PdfOptions } from './pdf/options'

export type ImageAction = 'none' | 'current' | 'assets' | 'custom'

/** Typing `from` and then a space turns it into `to` (e.g. `!=` → `≠`). */
export interface Replacement { from: string; to: string }

export const DEFAULT_REPLACEMENTS: Replacement[] = [
  { from: '->', to: '→' },
  { from: '<-', to: '←' },
  { from: '<->', to: '↔' },
  { from: '=>', to: '⇒' },
  { from: '<=>', to: '⇔' },
  { from: '!=', to: '≠' },
  { from: '<=', to: '≤' },
  { from: '>=', to: '≥' },
  { from: '~=', to: '≈' },
  { from: '+-', to: '±' },
]

export interface Settings extends LectureSettings {
  theme: 'system' | 'light' | 'dark'
  inheritFolderColors: boolean
  fontSize: number
  lineSpacing: number
  lineWidth: 'narrow' | 'normal' | 'wide' | 'full'
  restoreSession: boolean
  documentOpen: 'current' | 'window' | 'tab'
  defaultMode: 'rich' | 'source'
  spellcheck: boolean
  autoUpdate: boolean
  autoSave: boolean
  autoSaveDelay: number
  cleanPdfPaste: boolean
  /** What to do with an image that is pasted, dropped or inserted (Typora's "When Insert…"). */
  imageAction: ImageAction
  /** Folder for `imageAction: 'custom'`: `./`/`../`-relative to the document, or absolute. `${filename}` = document name. */
  imageFolder: string
  imageApplyLocal: boolean
  imageApplyOnline: boolean
  imageRelative: boolean
  replacements: Replacement[]
  /** The last choices in the PDF export dialog. */
  pdf: PdfOptions
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  inheritFolderColors: true,
  fontSize: 16,
  lineSpacing: 1.7,
  lineWidth: 'normal',
  restoreSession: true,
  documentOpen: 'current',
  defaultMode: 'rich',
  spellcheck: false,
  autoUpdate: true,
  autoSave: false,
  autoSaveDelay: 1500,
  cleanPdfPaste: true,
  imageAction: 'custom',
  imageFolder: './_assets',
  imageApplyLocal: true,
  imageApplyOnline: false,
  imageRelative: true,
  replacements: DEFAULT_REPLACEMENTS,
  pdf: DEFAULT_PDF_OPTIONS,
  lectureTemplate: DEFAULT_LECTURE_TEMPLATE,
  lectureRegex: '',
}

const isReplacement = (r: unknown): r is Replacement =>
  !!r && typeof (r as Replacement).from === 'string' && typeof (r as Replacement).to === 'string'

function withDefaults(raw: unknown): Settings {
  const merged = { ...DEFAULT_SETTINGS, ...(raw && typeof raw === 'object' ? raw : {}) }
  if (!Array.isArray(merged.replacements)) merged.replacements = DEFAULT_REPLACEMENTS
  merged.replacements = merged.replacements.filter(isReplacement)
  merged.pdf = pdfOptions(merged.pdf)
  if (merged.defaultMode !== 'source') merged.defaultMode = 'rich'
  if (merged.documentOpen !== 'window' && merged.documentOpen !== 'tab') merged.documentOpen = 'current'
  if (!Number.isFinite(merged.lineSpacing) || merged.lineSpacing < 1.2 || merged.lineSpacing > 2.2) merged.lineSpacing = DEFAULT_SETTINGS.lineSpacing
  if (![1000, 1500, 3000, 5000, 10000].includes(merged.autoSaveDelay)) merged.autoSaveDelay = DEFAULT_SETTINGS.autoSaveDelay
  if (typeof merged.restoreSession !== 'boolean') merged.restoreSession = true
  if (typeof merged.cleanPdfPaste !== 'boolean') merged.cleanPdfPaste = true
  if (typeof merged.autoUpdate !== 'boolean') merged.autoUpdate = DEFAULT_SETTINGS.autoUpdate
  if (typeof merged.inheritFolderColors !== 'boolean') merged.inheritFolderColors = DEFAULT_SETTINGS.inheritFolderColors
  try { lectureNaming(merged, 'Course') } catch {
    merged.lectureTemplate = DEFAULT_LECTURE_TEMPLATE
    merged.lectureRegex = ''
  }
  return merged
}

export async function loadSettings(): Promise<Settings> {
  setDefaultPaper(await invoke<[number, number] | null>('default_paper').catch(() => null))
  try {
    return withDefaults(await invoke('load_settings'))
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

export async function saveSettings(settings: Settings) {
  return invoke('save_settings', { settings })
}

/** Fires when another window (or this one) changed the settings. */
export function onSettingsChanged(cb: (s: Settings) => void) {
  void listen<Settings>('settings-changed', (e) => cb(withDefaults(e.payload)))
}

const WIDTHS = { narrow: '680px', normal: '820px', wide: '1040px', full: '100%' }
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)')
let currentTheme: Settings['theme'] = 'system'

function applyScheme() {
  const dark = currentTheme === 'dark' || (currentTheme === 'system' && darkQuery.matches)
  document.documentElement.dataset.scheme = dark ? 'dark' : 'light'
}
darkQuery.addEventListener('change', applyScheme)

export function applyAppearance(s: Settings) {
  currentTheme = s.theme
  applyScheme()
  const root = document.documentElement.style
  root.setProperty('--font-size', `${s.fontSize}px`)
  root.setProperty('--line-width', WIDTHS[s.lineWidth] ?? WIDTHS.normal)
  root.setProperty('--line-spacing', String(s.lineSpacing))
}
