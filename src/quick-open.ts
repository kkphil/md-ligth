import { basename, dirname } from './paths'
import { workspace } from './workspace'

const RESULT_LIMIT = 60

export function rankFiles(paths: string[], query: string): string[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return paths.slice(0, RESULT_LIMIT)
  const prefix: string[] = []
  const inside: string[] = []
  for (const path of paths) {
    const name = basename(path).toLowerCase()
    if (name.startsWith(needle)) prefix.push(path)
    else if (name.includes(needle)) inside.push(path)
  }
  return [...prefix, ...inside].slice(0, RESULT_LIMIT)
}

export function createQuickOpen(open: (path: string) => void) {
  const dialog = document.createElement('dialog')
  dialog.className = 'quick-open'
  dialog.setAttribute('aria-label', 'Quick Open')
  dialog.innerHTML = `
    <input type="search" placeholder="Find a file…" aria-label="Find a file" aria-controls="quick-open-files" aria-autocomplete="list" aria-expanded="true" role="combobox">
    <div id="quick-open-files" role="listbox" aria-label="Matching files"></div>
    <p role="status" hidden></p>`
  document.body.append(dialog)
  const input = dialog.querySelector('input')!
  const list = dialog.querySelector<HTMLDivElement>('[role=listbox]')!
  const status = dialog.querySelector('p')!
  let paths: string[] = []
  let results: string[] = []
  let active = 0
  let loading = false
  let failed = false
  let request = 0

  function select(index: number) {
    active = index
    const options = Array.from(list.children)
    options.forEach((el, i) => el.setAttribute('aria-selected', String(i === active)))
    const option = options[active]
    if (option) input.setAttribute('aria-activedescendant', option.id)
    else input.removeAttribute('aria-activedescendant')
    option?.scrollIntoView({ block: 'nearest' })
  }

  function accept(path: string | undefined) {
    if (!path) return
    dialog.close()
    open(path)
  }

  function render() {
    const selected = results[active]
    results = rankFiles(paths, input.value)
    list.replaceChildren(...results.map((path, i) => {
      const row = document.createElement('div')
      row.id = `quick-open-file-${i}`
      row.setAttribute('role', 'option')
      row.title = path
      const name = document.createElement('span')
      name.textContent = basename(path)
      const folder = document.createElement('small')
      folder.textContent = dirname(path)
      row.append(name, folder)
      row.addEventListener('click', () => accept(path))
      return row
    }))
    status.hidden = results.length > 0
    status.textContent = loading ? 'Looking for files…' : failed ? 'Could not list files.' : 'No matching files.'
    select(Math.max(0, results.indexOf(selected)))
  }

  input.addEventListener('input', () => { results = []; render() })
  input.addEventListener('keydown', (event) => {
    if (event.isComposing) return
    if (event.key === 'Enter') { event.preventDefault(); accept(results[active]) }
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && results.length) {
      event.preventDefault()
      const delta = event.key === 'ArrowDown' ? 1 : -1
      select((active + delta + results.length) % results.length)
    }
  })
  return async () => {
    if (dialog.open) { input.focus(); input.select(); return }
    const current = ++request
    paths = []
    results = []
    input.value = ''
    loading = true
    failed = false
    dialog.showModal()
    input.focus()
    render()
    const [recent, files] = await Promise.allSettled([
      workspace.list('files').then((recentPaths) => {
        if (current === request && dialog.open) { paths = recentPaths; render() }
        return recentPaths
      }),
      workspace.quickOpenFiles(),
    ])
    if (current !== request || !dialog.open) return
    loading = false
    failed = files.status === 'rejected' && recent.status === 'rejected'
    paths = [...new Set([...(recent.status === 'fulfilled' ? recent.value : []), ...(files.status === 'fulfilled' ? files.value : [])])]
    render()
  }

}
