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

/** Where the line starting at `pos` sits in the scroller, soft-wrapped lines above it included. */
export function sourceLineTop(textarea: HTMLTextAreaElement, scroller: HTMLElement, pos: number) {
  const mirror = document.createElement('div')
  mirror.className = 'paper source-find-marks'
  placeMirror(mirror, textarea)
  const line = document.createElement('span')
  line.textContent = '\u200b'
  mirror.append(textarea.value.slice(0, pos), line)
  textarea.before(mirror)
  const top = line.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop
  mirror.remove()
  return top
}

function placeMirror(mirror: HTMLElement, textarea: HTMLTextAreaElement) {
  mirror.style.left = `${textarea.offsetLeft}px`
  mirror.style.top = `${textarea.offsetTop}px`
  mirror.style.width = `${textarea.offsetWidth}px`
}

/** Textareas draw their own text, so mirror its layout for search marks. */
export function createSourceHighlights(textarea: HTMLTextAreaElement, scroller: HTMLElement) {
  const mirror = document.createElement('div')
  mirror.className = 'paper source-find-marks'
  mirror.setAttribute('aria-hidden', 'true')
  mirror.hidden = true
  textarea.before(mirror)
  return (ranges: FindRange[], active: number, reveal: boolean) => {
    mirror.hidden = !ranges.length || textarea.hidden
    if (mirror.hidden) return
    placeMirror(mirror, textarea)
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
    const bounds = reveal ? selected?.getBoundingClientRect() : null
    if (bounds) revealMatch(scroller, bounds.top, bounds.bottom)
  }
}

interface FindHooks {
  matches(query: string): FindRange[]
  /** Marks the matches; `reveal` also scrolls to the active one. */
  highlight(ranges: FindRange[], active: number, reveal: boolean): void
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

  /** Searches again and picks the first match at or after `start` (by default the current one). */
  function update(reveal = false, start = ranges[active]?.from ?? 0) {
    if (bar.hidden) return
    ranges = hooks.matches(query.value)
    active = ranges.findIndex((r) => r.from >= start)
    if (active === -1) active = ranges.length - 1
    render(reveal)
  }

  function render(reveal: boolean) {
    count.textContent = ranges.length ? `${active + 1} / ${ranges.length}` : query.value ? 'No matches' : ''
    for (const button of buttons) {
      if (['prev', 'next', 'replace', 'all'].includes(button.dataset.find!)) button.disabled = !ranges.length
    }
    hooks.highlight(ranges, active, reveal)
  }

  function step(delta: number) {
    if (!ranges.length) return
    active = (active + delta + ranges.length) % ranges.length
    render(true)
  }

  function applyReplacement(all: boolean) {
    if (active < 0) return
    const { from } = ranges[active]
    const wasLast = active === ranges.length - 1
    hooks.replace(all ? ranges : [ranges[active]], replacement.value)
    // Go on after the new text, which may contain the search term itself; from the last match back to the top.
    update(true, all || wasLast ? 0 : from + replacement.value.length)
    replacement.focus()
  }

  function close() {
    const match = active < 0 ? undefined : hooks.matches(query.value)[active]
    bar.hidden = true
    hooks.highlight([], -1, false)
    hooks.focusEditor(match)
  }

  query.addEventListener('input', () => update(true, 0))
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
      update(true)
    },
    /** The document changed: refresh the matches without scrolling away from where the user is typing. */
    update: () => update(),
  }
}
