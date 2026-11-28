/** User preferences, shared by all windows (a JSON file in the app's config folder). */
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'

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

export interface Settings {
  theme: 'system' | 'light' | 'dark'
  fontSize: number
  lineWidth: 'narrow' | 'normal' | 'wide' | 'full'
  spellcheck: boolean
  autoSave: boolean
  /** What to do with an image that is pasted, dropped or inserted (Typora's "When Insert…"). */
  imageAction: ImageAction
  /** Folder for `imageAction: 'custom'`: `./`/`../`-relative to the document, or absolute. `${filename}` = document name. */
  imageFolder: string
  imageApplyLocal: boolean
  imageApplyOnline: boolean
  imageRelative: boolean
  replacements: Replacement[]
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  fontSize: 16,
  lineWidth: 'normal',
  spellcheck: false,
  autoSave: false,
  imageAction: 'custom',
  imageFolder: './_assets',
  imageApplyLocal: true,
  imageApplyOnline: false,
  imageRelative: true,
  replacements: DEFAULT_REPLACEMENTS,
}

const isReplacement = (r: unknown): r is Replacement =>
  !!r && typeof (r as Replacement).from === 'string' && typeof (r as Replacement).to === 'string'

function withDefaults(raw: unknown): Settings {
  const merged = { ...DEFAULT_SETTINGS, ...(raw && typeof raw === 'object' ? raw : {}) }
  if (!Array.isArray(merged.replacements)) merged.replacements = DEFAULT_REPLACEMENTS
  merged.replacements = merged.replacements.filter(isReplacement)
  return merged
}

export async function loadSettings(): Promise<Settings> {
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
}
