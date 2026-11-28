export interface FindRange { from: number; to: number }

export function findRanges(text: string, query: string): FindRange[] {
  if (!query) return []
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')
  return Array.from(text.matchAll(pattern), (match) => ({ from: match.index, to: match.index + match[0].length }))
}

export function revealMatch(scroller: HTMLElement, top: number, bottom: number) {
  const viewport = scroller.getBoundingClientRect()
  if (top < viewport.top || bottom > viewport.bottom) {
    scroller.scrollTop += (top + bottom - viewport.top - viewport.bottom) / 2
  }
}

/** Textareas draw their own text, so mirror its layout for search marks. */
export function createSourceHighlights(textarea: HTMLTextAreaElement, scroller: HTMLElement) {
  const mirror = document.createElement('div')
  mirror.className = 'paper source-find-marks'
  mirror.setAttribute('aria-hidden', 'true')
  mirror.hidden = true
  textarea.before(mirror)
  return (ranges: FindRange[], active: number) => {
    mirror.hidden = !ranges.length || textarea.hidden
    if (mirror.hidden) return
    mirror.style.left = `${textarea.offsetLeft}px`
    mirror.style.top = `${textarea.offsetTop}px`
    mirror.style.width = `${textarea.offsetWidth}px`
    const fragments = document.createDocumentFragment()
    let last = 0
    let selected: HTMLElement | undefined
    ranges.forEach(({ from, to }, i) => {
      const mark = document.createElement('mark')
      mark.className = i === active ? 'find-hit active' : 'find-hit'
      mark.textContent = textarea.value.slice(from, to)
      fragments.append(textarea.value.slice(last, from), mark)
      last = to
      if (i === active) selected = mark
    })
    fragments.append(textarea.value.slice(last), '\u200b')
    mirror.replaceChildren(fragments)
    const bounds = selected?.getBoundingClientRect()
    if (bounds) revealMatch(scroller, bounds.top, bounds.bottom)
  }
}

interface FindHooks {
  matches(query: string): FindRange[]
  highlight(ranges: FindRange[], active: number): void
  replace(ranges: FindRange[], text: string): void
  focusEditor(range?: FindRange): void
}

export function createFindBar(anchor: HTMLElement, hooks: FindHooks) {
  const bar = document.createElement('div')
  bar.className = 'find-bar'
  bar.hidden = true
  bar.setAttribute('role', 'search')
  bar.innerHTML = `
    <input type="search" placeholder="Find" aria-label="Find in document">
    <output aria-live="polite"></output>
    <button type="button" data-find="prev" title="Previous match (⇧↩)" aria-label="Previous match">↑</button>
    <button type="button" data-find="next" title="Next match (↩)" aria-label="Next match">↓</button>
    <button type="button" data-find="toggle" aria-expanded="false">Replace…</button>
    <button type="button" data-find="close" title="Close (Esc)" aria-label="Close find">×</button>
    <div class="find-replace" hidden>
      <input type="text" placeholder="Replace with" aria-label="Replace with">
      <button type="button" data-find="replace">Replace</button>
      <button type="button" data-find="all">Replace All</button>
    </div>`
  anchor.after(bar)
  const query = bar.querySelector<HTMLInputElement>('input[type=search]')!
  const replacement = bar.querySelector<HTMLInputElement>('input[type=text]')!
  const replacementRow = bar.querySelector<HTMLElement>('.find-replace')!
  const count = bar.querySelector('output')!
  const buttons = [...bar.querySelectorAll<HTMLButtonElement>('[data-find]')]
  let ranges: FindRange[] = []
  let active = -1

  function update(reset = false) {
    if (bar.hidden) return
    const previous = ranges[active]?.from
    ranges = hooks.matches(query.value)
    active = ranges.length ? (reset || previous === undefined ? 0 : ranges.findIndex((r) => r.from >= previous)) : -1
    if (active === -1 && ranges.length) active = ranges.length - 1
    render()
  }

  function render() {
    count.textContent = ranges.length ? `${active + 1} / ${ranges.length}` : query.value ? 'No matches' : ''
    for (const button of buttons) {
      if (['prev', 'next', 'replace', 'all'].includes(button.dataset.find!)) button.disabled = !ranges.length
    }
    hooks.highlight(ranges, active)
  }

  function step(delta: number) {
    if (!ranges.length) return
    active = (active + delta + ranges.length) % ranges.length
    render()
  }

  function applyReplacement(all: boolean) {
    if (active < 0) return
    hooks.replace(all ? ranges : [ranges[active]], replacement.value)
    update()
    replacement.focus()
  }

  function close() {
    const match = active < 0 ? undefined : hooks.matches(query.value)[active]
    bar.hidden = true
    hooks.highlight([], -1)
    hooks.focusEditor(match)
  }

  query.addEventListener('input', () => update(true))
  bar.addEventListener('keydown', (event) => {
    if (event.isComposing) return
    if (event.key === 'Escape') { event.preventDefault(); close() }
    if (event.key === 'Enter' && event.target === query) { event.preventDefault(); step(event.shiftKey ? -1 : 1) }
    if (event.key === 'Enter' && event.target === replacement) { event.preventDefault(); applyReplacement(false) }
  })
  for (const button of buttons) button.addEventListener('click', () => {
    switch (button.dataset.find) {
      case 'prev': step(-1); break
      case 'next': step(1); break
      case 'toggle':
        replacementRow.hidden = !replacementRow.hidden
        button.setAttribute('aria-expanded', String(!replacementRow.hidden))
        if (!replacementRow.hidden) replacement.focus()
        break
      case 'replace': applyReplacement(false); break
      case 'all': applyReplacement(true); break
      case 'close': close(); break
    }
  })

  return {
    open() {
      bar.hidden = false
      query.focus()
      query.select()
      update()
    },
    update,
  }
}
