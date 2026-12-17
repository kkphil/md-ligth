import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { dirname, normalize } from './paths'
import { toast } from './toast'

const palette = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'gray', 'pink'] as const
export type PathColor = typeof palette[number]
type ColorKind = 'file' | 'folder'
type PathColors = Record<'files' | 'folders', Record<string, PathColor>>

function colorKey(path: string) {
  return normalize(path).replace(/^[a-z]:/i, (drive) => drive.toUpperCase()).replace(/^([A-Z]:)$/, '$1/')
}

export function createPathColors(onChange: () => void) {
  let colors: PathColors = { files: {}, folders: {} }
  const file = (path: string) => colors.files[colorKey(path)] ?? null
  const folder = (path: string) => colors.folders[colorKey(path)] ?? null

  return {
    file,
    folder,
    inherited(path: string): PathColor | null {
      let dir = colorKey(dirname(path))
      for (;;) {
        const color = colors.folders[dir]
        if (color) return color
        const parent = colorKey(dirname(dir))
        if (parent === dir) return null
        dir = parent
      }
    },
    async load() {
      let changed = false
      await listen<PathColors>('path-colors-changed', ({ payload }) => {
        changed = true
        colors = payload
        onChange()
      })
      const saved = await invoke<PathColors>('load_path_colors')
      if (!changed) {
        colors = saved
        onChange()
      }
    },
    async set(kind: ColorKind, path: string, color: PathColor | null) {
      await invoke('set_path_color', { kind, path: colorKey(path), color })
    },
    async moveFile(from: string, to: string) {
      await invoke('move_file_color', { from: colorKey(from), to: colorKey(to) })
    },
  }
}

export function applyPathColor(element: HTMLElement, color: PathColor | null) {
  if (color) element.dataset.pathColor = color
  else delete element.dataset.pathColor
}

export function createColorPicker() {
  const popup = document.createElement('div')
  popup.className = 'popup color-picker'
  popup.id = 'color-picker'
  popup.hidden = true
  popup.setAttribute('role', 'group')
  document.body.append(popup)
  let anchor: HTMLButtonElement | null = null

  function close(restoreFocus = false) {
    const previous = anchor
    anchor = null
    popup.hidden = true
    previous?.setAttribute('aria-expanded', 'false')
    if (restoreFocus) previous?.focus({ preventScroll: true })
  }

  document.addEventListener('pointerdown', (event) => {
    if (anchor && !popup.contains(event.target as Node) && !anchor.contains(event.target as Node)) close()
  })
  document.addEventListener('keydown', (event) => {
    if (!anchor || event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    close(true)
  }, true)
  popup.addEventListener('focusout', (event) => {
    if (event.relatedTarget && event.relatedTarget !== anchor && !popup.contains(event.relatedTarget as Node)) close()
  })
  document.addEventListener('scroll', (event) => {
    if (anchor && event.target instanceof Element && event.target.contains(anchor)) close()
  }, true)
  window.addEventListener('blur', () => close())
  window.addEventListener('resize', () => close())

  function open(button: HTMLButtonElement, kind: ColorKind, current: PathColor | null, inherited: PathColor | null,
                select: (color: PathColor | null) => Promise<void> | void) {
    if (anchor === button) return close()
    close()
    anchor = button
    button.setAttribute('aria-expanded', 'true')
    popup.setAttribute('aria-label', kind === 'file' ? 'File color' : 'Folder color')

    function option(color: PathColor | null, label: string) {
      const choice = document.createElement('button')
      choice.type = 'button'
      choice.title = label
      choice.setAttribute('aria-label', label)
      choice.setAttribute('aria-pressed', String(current === color))
      choice.addEventListener('click', () => {
        close(true)
        Promise.resolve(select(color)).catch(() => toast('Could not save the color.'))
      })
      return choice
    }

    const swatches = document.createElement('div')
    swatches.className = 'color-swatches'
    for (const color of palette) {
      const swatch = option(color, color[0].toUpperCase() + color.slice(1))
      applyPathColor(swatch, color)
      swatches.append(swatch)
    }
    const reset = option(null, inherited ? 'Use Folder Color' : 'No Color')
    reset.className = 'color-reset'
    reset.textContent = reset.title
    popup.replaceChildren(swatches, reset)
    popup.hidden = false

    const rect = button.getBoundingClientRect()
    const y = rect.bottom + 5
    popup.style.left = `${Math.max(6, Math.min(rect.left, window.innerWidth - popup.offsetWidth - 6))}px`
    popup.style.top = `${y + popup.offsetHeight < window.innerHeight ? y : Math.max(6, rect.top - popup.offsetHeight - 5)}px`
    popup.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true })
  }

  return { open, close }
}
